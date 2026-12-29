import * as QRCode from "qrcode";
import jsQR from "jsqr";
import * as core from "./core";
import * as app from "./app";
import { packInspectionStatuses, unpackInspectionStatuses } from "../lib/inspectionSync";
import { createLiveSyncProof, verifyLiveSyncProof } from "../lib/liveSyncAuth";
import { createPermissiveLiveSnapshot } from "../lib/liveSyncPayload";
import {
    compareLiveSyncRevisions,
    decodeLiveSyncRevisions,
    encodeLiveSyncRevisions,
    type LiveSyncMetadata,
    type LiveSyncRevision,
    type LiveSyncStatusRevisions,
} from "../lib/liveSyncRevision";
import {
    decodeLiveSignalBytes,
    decodeLiveSignalPayload,
    decodeLiveSignalTokenBytes,
    encodeLiveSignalPayload,
    type LiveSignalDescription,
} from "../lib/liveSignal";
import { getLiveSyncDataTier, type LivePeerSyncState } from "../lib/liveSyncState";
import { countRecentLiveSyncHeartbeats } from "../lib/liveSyncPresence";
import {
    countDeferredLiveSyncSnapshots,
    createDeferredLiveSyncEnvelopeId,
    decryptDeferredLiveSyncSnapshot,
    encryptDeferredLiveSyncSnapshot,
    isDeferredLiveSyncEnvelope,
    listDeferredLiveSyncSnapshots,
    saveDeferredLiveSyncSnapshot,
    deleteDeferredLiveSyncSnapshot,
    type DeferredLiveSyncEnvelope,
} from "../lib/liveSyncDeferred";

let syncStream: MediaStream | null = null;
let syncCameraRequestId = 0;
let scanLoopActive = false;
let liveScanLoopActive = false;
let liveScanRunner: (() => void) | null = null;
let lastScannedPayload = "";
let lastScannedAt = 0;
let lockedSyncOrientation: OrientationLockType | null = null;
enum LiveSyncRole {
    HOST = "host",
    CLIENT = "client",
}
type LivePairingMethod = "qr" | "manual";
type PersistedHostPeer = {
    deviceId: string;
    deviceName?: string;
    forcedPermissive: boolean;
};
type PersistedLiveSession = {
    v: 1;
    role: LiveSyncRole | null;
    hostDeviceId: string | null;
    peers: PersistedHostPeer[];
};
type LiveStatusValues = {
    attendance: core.AttendanceStatus[];
    inspection: core.InspectionStatus[];
    removedStudents: boolean[];
};
type PersistedLiveRevisions = {
    v: 1;
    counter: number;
    attendance: LiveSyncRevision[];
    inspection: LiveSyncRevision[];
    removedStudents: LiveSyncRevision[];
    values: LiveStatusValues;
};
const liveSessionStorageKey = "vex-live-sync-session-v1";

function isPersistedLiveSession(value: unknown): value is PersistedLiveSession {
    if (!value || typeof value !== "object") return false;
    const stored = value as Partial<PersistedLiveSession>;
    return stored.v === 1
        && (stored.role === null || stored.role === LiveSyncRole.HOST || stored.role === LiveSyncRole.CLIENT)
        && (stored.hostDeviceId === null
            || (typeof stored.hostDeviceId === "string" && stored.hostDeviceId.length <= 128))
        && Array.isArray(stored.peers)
        && stored.peers.every((peer) =>
            Boolean(peer)
            && typeof peer.deviceId === "string"
            && peer.deviceId.length > 0
            && peer.deviceId.length <= 128
            && (peer.deviceName === undefined
                || (typeof peer.deviceName === "string" && peer.deviceName.length <= 40))
            && typeof peer.forcedPermissive === "boolean"
        );
}

function readPersistedLiveSession(): PersistedLiveSession | null {
    const raw = localStorage.getItem(liveSessionStorageKey);
    if (!raw) return null;
    try {
        const value: unknown = JSON.parse(raw);
        if (isPersistedLiveSession(value)) return value;
    } catch (sessionError) {
        localStorage.removeItem(liveSessionStorageKey);
        core.showErrorPopup(
            `Saved live-sync session data could not be read: ${
                sessionError instanceof Error ? sessionError.message : String(sessionError)
            }`,
        );
        return null;
    }
    localStorage.removeItem(liveSessionStorageKey);
    core.showErrorPopup("Saved live-sync session data was invalid and has been cleared.");
    return null;
}

const restoredLiveSession = readPersistedLiveSession();
const persistedHostPeers = new Map(
    (restoredLiveSession?.peers || []).map((peer) => [
        peer.deviceId,
        {
            deviceId: peer.deviceId,
            ...(peer.deviceName ? { deviceName: peer.deviceName } : {}),
            forcedPermissive: peer.forcedPermissive,
        },
    ]),
);
let liveRole: LiveSyncRole | null = restoredLiveSession?.role || null;
let liveClientHostDeviceId = restoredLiveSession?.hostDeviceId || null;
let livePairingMethod: LivePairingMethod = "qr";
let liveInitialSnapshotPending = false;
let guestAwaitingConflictResolution = false;
let liveClientHeartbeatTimer: number | null = null;
let liveHostKeepAliveTimer: number | null = null;
const liveKeepAliveIntervalMs = 30_000;
const liveKeepAliveTimeoutMs = 60_000;
const liveKeepAliveCheckIntervalMs = 5_000;
const liveKeepAliveProbeTimeoutMs = 15_000;
type HostKeepAliveState = {
    connectedAt: number;
    lastReceivedAt: number | null;
    probeAttempts: number;
    probeTimer: number | null;
};
let clientPeer: RTCPeerConnection | null = null;
let clientChannel: RTCDataChannel | null = null;
const hostPeers = new Map<string, RTCPeerConnection>();
const hostChannels = new Map<string, RTCDataChannel>();
const hostKeepAliveStates = new Map<string, HostKeepAliveState>();
let lastBroadcastLiveDeviceCount: number | null = null;
let lastResponsiveHostSessions = new Set<string>();
const hostPeerSyncStates = new Map<string, LivePeerSyncState>();
const hostPeerStateAnnouncements = new Map<string, string>();
const hostPeerDeviceIds = new Map<string, string>();
const hostPeerNamesAnnounced = new Set<string>();
const hostPeerForcedPermissive = new Map<string, boolean>();
const hostForcedPermissiveAcknowledged = new Set<string>();
const hostPeerAuthenticatedEvents = new Map<string, string>();
const hostAuthChallenges = new Map<string, { eventId: string; challenge: string }>();
const hostInitialSnapshotPending = new Set<string>();
const hostSendSequences = new Map<string, number>();
const hostReceiveSequences = new Map<string, number>();
const hostAcknowledgedSequences = new Map<string, number>();
const intentionallyClosedLiveChannels = new WeakSet<RTCDataChannel>();
let pendingHostOfferSession: string | null = null;
let clientHostSyncState: LivePeerSyncState | null = null;
let liveClientHostDeviceName: string | null = null;
let liveClientDeviceCount = 0;
let clientHostIdentityAnnounced = false;
let clientDeviceNameSent = false;
let clientSyncStateAnnouncement = "";
let clientSyncQueue: Promise<void> = Promise.resolve();
let deferredClientHostCounts = new Map<string, number>();
const deferredKeyWarningEvents = new Set<string>();
let clientAuthenticatedEvent: string | null = null;
let clientAuthChallenge: { eventId: string; sessionId: string; challenge: string } | null = null;
let liveSnapshotReceiveQueue: Promise<void> = Promise.resolve();
let liveRevisionEventId: string | null = null;
let liveRevisionCounter = 0;
let liveAttendanceRevisions: LiveSyncRevision[] = [];
let liveInspectionRevisions: LiveSyncRevision[] = [];
let liveRemovedStudentRevisions: LiveSyncRevision[] = [];
let livePersistedStatusValues: LiveStatusValues | null = null;
let clientSendSequence = 0;
let clientReceiveSequence = 0;
let clientAcknowledgedSequence = 0;
let observedLiveStatusState: {
    attendance: core.AttendanceStatus[];
    inspection: core.InspectionStatus[];
    removedStudents: boolean[];
} | null = null;
const discrepancies = new Map<string, { name: string; local: core.AttendanceStatus; incoming: core.AttendanceStatus }>();
const pendingSyncChoices = new Map<string, {
    record: core.RecordEntry;
    incoming: core.AttendanceStatus;
    sourceDevice: core.SyncDevice | null;
}>();

function isSyncDevice(value: unknown): value is core.SyncDevice {
    if (!value || typeof value !== "object") return false;
    const device = value as { id?: unknown; role?: unknown };
    return typeof device.id === "string"
        && (device.role === "hub" || device.role === "device");
}

function isSyncNotes(value: unknown): value is core.SyncNotes {
    if (!value || typeof value !== "object") return false;
    const notes = value as { teams?: unknown; students?: unknown };
    const isEntry = (entry: unknown): entry is core.NoteEntry => {
        if (!entry || typeof entry !== "object") return false;
        const note = entry as Partial<core.NoteEntry>;
        return typeof note.eventId === "string"
            && typeof note.teamCode === "string"
            && (note.division === core.Division.ES || note.division === core.Division.MS)
            && typeof note.note === "string"
            && typeof note.updatedAt === "string"
            && typeof note.deviceId === "string"
            && (note.studentName === undefined || typeof note.studentName === "string");
    };
    return Array.isArray(notes.teams)
        && notes.teams.every(isEntry)
        && Array.isArray(notes.students)
        && notes.students.every(isEntry);
}

function requireConfidentialAccess(): void {
    if (core.state.accessLevel !== "confidential") {
        throw new Error("Attendance sync is only available with confidential access.");
    }
}

function stopSyncCamera(): void {
    syncCameraRequestId += 1;
    scanLoopActive = false;
    liveScanLoopActive = false;
    syncStream?.getTracks().forEach((track) => track.stop());
    syncStream = null;
    core.syncVideo.srcObject = null;
    core.liveSyncVideo.srcObject = null;
}

function resetFailedLiveJoin(): void {
    if (liveRole !== LiveSyncRole.CLIENT || clientPeer) return;
    liveRole = null;
    clientHostSyncState = null;
    setDeferredSyncStatus("");
    liveClientHostDeviceName = null;
    clientHostIdentityAnnounced = false;
    clientDeviceNameSent = false;
    clientSyncStateAnnouncement = "";
    clientAuthenticatedEvent = null;
    clientAuthChallenge = null;
    liveClientHostDeviceId = null;
    liveInitialSnapshotPending = false;
    persistLiveSession();
    core.hostWebRTCButton.disabled = false;
    core.joinWebRTCButton.disabled = false;
    core.disconnectWebRTCButton.disabled = true;
    core.liveQrPanel.hidden = true;
    core.liveScannerPanel.hidden = true;
    core.liveSyncCanvas.hidden = true;
    core.liveSyncVideo.hidden = true;
    core.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
    setLiveSyncStatus("Live sync is disconnected");
    core.liveHostOfferText.value = "";
    core.liveHostAnswerText.value = "";
    core.liveClientOfferText.value = "";
    core.liveClientAnswerText.value = "";
    updateLivePairingPresentation();
}

async function lockSyncOrientation(): Promise<void> {
    const orientation = screen.orientation;
    if (!orientation?.lock) return;
    const lockType: OrientationLockType = orientation.type.startsWith("landscape") ? "landscape" : "portrait";
    try {
        await orientation.lock(lockType);
        lockedSyncOrientation = lockType;
    } catch (orientationError) {
        console.warn("Screen orientation could not be locked for QR sync.", orientationError);
    }
}

function unlockSyncOrientation(): void {
    if (!lockedSyncOrientation) return;
    screen.orientation.unlock();
    lockedSyncOrientation = null;
}

async function startSyncCamera(
    deviceId?: string,
    video: HTMLVideoElement = core.syncVideo,
    select: HTMLSelectElement = core.cameraSelect,
    selectWrap: HTMLElement = core.cameraSelectWrap,
    live: boolean = false,
): Promise<void> {
    stopSyncCamera();
    const requestId = syncCameraRequestId;
    try {
        if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error("Camera access is not available in this browser or page context.");
        }
        const videoConstraints: MediaTrackConstraints = {
            width: { ideal: 1280 },
            height: { ideal: 720 },
        };
        if (deviceId) videoConstraints.deviceId = { exact: deviceId };
        else videoConstraints.facingMode = { ideal: "environment" };
        const acquiredStream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
        });
        if (requestId !== syncCameraRequestId
            || (live && (!core.liveSyncDialog.open || livePairingMethod !== "qr"))) {
            acquiredStream.getTracks().forEach((track) => track.stop());
            return;
        }
        syncStream = acquiredStream;
        const activeStream = syncStream;
        activeStream.getVideoTracks()[0]?.addEventListener("ended", () => {
            if (syncStream !== activeStream) return;
            stopSyncCamera();
            video.hidden = true;
            resetFailedLiveJoin();
            core.showErrorPopup("The selected video source stopped. Choose another camera to continue.");
        });
        video.srcObject = syncStream;
        await video.play();
        if (requestId !== syncCameraRequestId) return;
        let devices: MediaDeviceInfo[] = [];
        try {
            devices = (await navigator.mediaDevices.enumerateDevices())
                .filter((device) => device.kind === "videoinput");
        } catch (enumerateError) {
            console.warn("Available cameras could not be listed.", enumerateError);
        }
        if (requestId !== syncCameraRequestId) return;
        const selectedId = syncStream.getVideoTracks()[0]?.getSettings().deviceId || deviceId || "";
        select.replaceChildren(...devices.map((device, index) => {
            const option = new Option(device.label || `Camera ${index + 1}`, device.deviceId);
            option.selected = device.deviceId === selectedId;
            return option;
        }));
        selectWrap.hidden = devices.length < 2;
        if (live) liveScanLoopActive = true;
        else scanLoopActive = true;
    } catch (cameraError) {
        if (requestId !== syncCameraRequestId) return;
        stopSyncCamera();
        video.hidden = true;
        resetFailedLiveJoin();
        throw cameraError;
    }
}

async function detectQrCode(
    video: HTMLVideoElement,
    detector: BarcodeDetector | null,
    canvas: HTMLCanvasElement,
    context: CanvasRenderingContext2D | null,
): Promise<string | undefined> {
    if (detector) {
        const codes = await detector.detect(video);
        const detected = codes[0]?.rawValue;
        if (detected) return detected;
    }
    if (!context) return undefined;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(image.data, image.width, image.height)?.data;
}

function detectLiveQrCode(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    context: CanvasRenderingContext2D | null,
): { data: string; bytes: Uint8Array } | undefined {
    if (!context) return undefined;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const detected = jsQR(image.data, image.width, image.height);
    return detected
        ? { data: detected.data, bytes: Uint8Array.from(detected.binaryData) }
        : undefined;
}

function stopAfterScanError(video: HTMLVideoElement, scanError: unknown): void {
    stopSyncCamera();
    video.hidden = true;
    resetFailedLiveJoin();
    core.showErrorPopup(scanError instanceof Error ? scanError.message : String(scanError));
}

function closeSyncDialog(): void {
    stopSyncCamera();
    unlockSyncOrientation();
    core.syncDialog.close();
}

function closeLiveSyncDialog(): void {
    stopSyncCamera();
    unlockSyncOrientation();
    core.liveSyncDialog.close();
}

function closeLiveChannelIntentionally(channel: RTCDataChannel): void {
    intentionallyClosedLiveChannels.add(channel);
    if (channel.readyState !== "closed") channel.close();
}

function disconnectLiveSync(): void {
    stopSyncCamera();
    stopLiveKeepAlive();
    hostKeepAliveStates.forEach((state) => {
        if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    });
    hostKeepAliveStates.clear();
    lastBroadcastLiveDeviceCount = null;
    lastResponsiveHostSessions.clear();
    liveClientDeviceCount = 0;
    if (clientChannel) closeLiveChannelIntentionally(clientChannel);
    hostChannels.forEach(closeLiveChannelIntentionally);
    clientPeer?.close();
    clientPeer = null;
    clientChannel = null;
    hostPeers.forEach((peer) => peer.close());
    hostPeers.clear();
    hostChannels.clear();
    hostPeerSyncStates.clear();
    hostPeerStateAnnouncements.clear();
    hostPeerDeviceIds.clear();
    hostPeerNamesAnnounced.clear();
    hostPeerForcedPermissive.clear();
    hostForcedPermissiveAcknowledged.clear();
    hostPeerAuthenticatedEvents.clear();
    hostAuthChallenges.clear();
    hostInitialSnapshotPending.clear();
    persistedHostPeers.clear();
    pendingHostOfferSession = null;
    clientHostSyncState = null;
    liveClientHostDeviceName = null;
    clientHostIdentityAnnounced = false;
    clientDeviceNameSent = false;
    clientSyncStateAnnouncement = "";
    clientAuthenticatedEvent = null;
    clientAuthChallenge = null;
    clientSendSequence = 0;
    clientReceiveSequence = 0;
    clientAcknowledgedSequence = 0;
    liveClientHostDeviceId = null;
    liveRole = null;
    liveInitialSnapshotPending = false;
    guestAwaitingConflictResolution = false;
    setDeferredSyncStatus("");
    setLiveSyncIndicator(false, "Live sync inactive");
    setLiveSyncStatus("Live sync is disconnected");
    core.liveSyncCanvas.hidden = true;
    core.liveQrPanel.hidden = true;
    core.liveScannerPanel.hidden = true;
    core.liveSyncVideo.hidden = true;
    core.regenerateLiveQrButton.hidden = true;
    core.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
    core.disconnectWebRTCButton.disabled = true;
    core.hostWebRTCButton.disabled = false;
    core.joinWebRTCButton.disabled = false;
    core.liveHostOfferText.value = "";
    core.liveHostAnswerText.value = "";
    core.liveClientOfferText.value = "";
    core.liveClientAnswerText.value = "";
    if (core.liveHostPeerDialog.open) core.liveHostPeerDialog.close();
    localStorage.removeItem(liveSessionStorageKey);
    updateLivePairingPresentation();
}

function backToSyncMethods(fromQr: boolean): void {
    stopSyncCamera();
    unlockSyncOrientation();
    if (fromQr) core.syncDialog.close();
    else core.liveSyncDialog.close();
    core.syncMethodDialog.showModal();
}

async function createSyncPayload(): Promise<string> {
    if (!core.state.accessLevel) throw new Error("Enter an event password before syncing.");
    if (!core.state.eventId) throw new Error("Select an event before syncing.");
    if (core.state.accessLevel === "confidential" && !core.state.records.length) {
        throw new Error("Select an event before syncing.");
    }
    if (core.state.accessLevel === "permissive" && !core.state.teams.length) {
        throw new Error("Select an event before syncing team notes.");
    }
    const bytes = new Uint8Array(Math.ceil(core.state.records.length / 4));
    if (core.state.accessLevel === "confidential") {
        core.state.records.forEach((record, index) => {
            const statusCode = core.statusCodes[core.getAttendanceStatus(record)];
            bytes[Math.floor(index / 4)] |= statusCode << ((index % 4) * 2);
        });
    }
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    const packedStatuses = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const payload: core.SyncPayload = {
        v: 6,
        m: core.state.accessLevel,
        e: core.state.eventId,
        h: core.state.accessLevel === "confidential"
            ? await core.getDatasetHash()
            : await core.getInspectionDatasetHash(),
        s: core.state.accessLevel === "confidential" ? packedStatuses : "",
        i: encodeInspectionStatuses(),
        r: core.state.accessLevel === "confidential" ? core.getRemovedStudentIndices() : [],
        d: {
            id: core.state.deviceId,
            role: liveRole === LiveSyncRole.HOST ? "hub" : "device",
        },
        n: core.getEventNotes(),
    };
    return JSON.stringify(payload);
}

function decodePackedStatuses(value: string): Array<[number, core.AttendanceStatus]> {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const requiredBytes = Math.ceil(core.state.records.length / 4);
    if (binary.length < requiredBytes) throw new Error("This QR code does not contain all attendance statuses.");
    const statuses: Array<[number, core.AttendanceStatus]> = [];
    core.state.records.forEach((_, index) => {
        const statusCode = binary.charCodeAt(Math.floor(index / 4)) >> ((index % 4) * 2) & 3;
        const status = core.codeStatuses[statusCode];
        if (status !== core.AttendanceStatus.UNPROCESSED) statuses.push([index, status]);
    });
    return statuses;
}

const inspectionStatusCodes: core.InspectionStatus[] = [
    core.InspectionStatus.NOT_INSPECTED,
    core.InspectionStatus.PARTIALLY_INSPECTED,
    core.InspectionStatus.INSPECTED,
];

function encodeInspectionStatuses(): string {
    const teams = core.getEventInspectionTeams();
    const statusCodes = teams.map((team) =>
        inspectionStatusCodes.indexOf(core.getTeamInspectionStatus(team.teamCode, team.division))
    );
    return packInspectionStatuses(statusCodes);
}

function applyInspectionStatuses(
    value: string | undefined,
    source: "qr-sync" | "live-sync",
    sourceDevice: core.SyncDevice,
    preserveNotInspected: boolean = false,
): void {
    if (value === undefined) return;
    const teams = core.getEventInspectionTeams();
    const statusCodes = unpackInspectionStatuses(value, teams.length);
    const statuses = teams.map((team, index) => {
        const status = inspectionStatusCodes[statusCodes[index]];
        if (!status) throw new Error("This sync payload contains an invalid inspection status.");
        return { team, status };
    });
    let changed = false;
    statuses.forEach(({ team, status }) => {
        if (preserveNotInspected && status === core.InspectionStatus.NOT_INSPECTED) return;
        if (core.getTeamInspectionStatus(team.teamCode, team.division) === status) return;
        core.setInspectionStatus(team.teamCode, team.division, status, source, sourceDevice);
        changed = true;
    });
    if (changed) core.saveInspection();
}

function getSnapshotRevisions(payload: core.ParsedSyncPayload): LiveSyncStatusRevisions {
    if ((payload.m !== "permissive" && payload.m !== "confidential")
        || !isLiveSyncMetadata(payload.live, payload.m)) {
        throw new Error("The live sync snapshot does not contain valid revisions.");
    }
    return decodeLiveSyncRevisions(payload.live.revisions, {
        attendance: payload.m === "confidential" ? core.state.records.length : 0,
        inspection: core.getEventInspectionTeams().length,
        removedStudents: payload.m === "confidential" ? core.state.records.length : 0,
    });
}

function applyRevisionAwareInspectionStatuses(
    value: string | undefined,
    incomingRevisions: LiveSyncRevision[],
    preserveNotInspected: boolean,
    sourceDevice: core.SyncDevice,
): void {
    if (value === undefined) return;
    syncLiveRevisionState();
    const teams = core.getEventInspectionTeams();
    const statusCodes = unpackInspectionStatuses(value, teams.length);
    let changed = false;
    teams.forEach((team, index) => {
        const status = inspectionStatusCodes[statusCodes[index]];
        const incomingRevision = incomingRevisions[index];
        if (!status || !incomingRevision) {
            throw new Error("This live sync contains invalid inspection revisions.");
        }
        if (compareLiveSyncRevisions(incomingRevision, liveInspectionRevisions[index]) <= 0) return;
        if (!(preserveNotInspected && status === core.InspectionStatus.NOT_INSPECTED)
            && core.getTeamInspectionStatus(team.teamCode, team.division) !== status) {
            core.setInspectionStatus(team.teamCode, team.division, status, "live-sync", sourceDevice);
            changed = true;
        }
        liveInspectionRevisions[index] = incomingRevision;
        liveRevisionCounter = Math.max(liveRevisionCounter, incomingRevision.counter);
    });
    if (changed) core.saveInspection();
}

function applyRevisionAwareRemovedStudents(
    removedIndices: number[],
    incomingRevisions: LiveSyncRevision[],
    sourceDevice: core.SyncDevice,
): void {
    syncLiveRevisionState();
    const removed = new Set(core.getRemovedStudentIndices());
    const incomingRemoved = new Set(removedIndices);
    core.state.records.forEach((record, index) => {
        const incomingRevision = incomingRevisions[index];
        if (!incomingRevision) throw new Error("This live sync contains invalid student revisions.");
        if (compareLiveSyncRevisions(incomingRevision, liveRemovedStudentRevisions[index]) <= 0) return;
        if (incomingRemoved.has(index)) removed.add(index);
        else removed.delete(index);
        liveRemovedStudentRevisions[index] = incomingRevision;
        liveRevisionCounter = Math.max(liveRevisionCounter, incomingRevision.counter);
    });
    core.mergeRemovedStudentIndices([...removed], "live-sync", sourceDevice);
}

function isRemovedStudentIndices(value: unknown): value is number[] {
    return Array.isArray(value)
        && value.every((index) =>
            typeof index === "number"
            && Number.isInteger(index)
            && index >= 0
            && index < core.state.records.length
        );
}

async function refreshSyncQr(): Promise<void> {
    const payload = await createSyncPayload();
    await QRCode.toCanvas(core.syncCanvas, payload, { errorCorrectionLevel: "M", margin: 2, width: 320 });
}

const liveSnapshotPrefix = "vex-sync:";
const liveSyncStatePrefix = "vex-state:";
const liveDeviceNamePrefix = "vex-name:";
const liveKeepAlivePrefix = "vex-live:";
const liveAuthChallengePrefix = "vex-auth-challenge:";
const liveAuthResponsePrefix = "vex-auth-response:";
const liveForcePermissiveMessage = "vex-access:force-permissive";
const liveHeartbeatMessage = `${liveKeepAlivePrefix}heartbeat`;
const liveProbeMessage = `${liveKeepAlivePrefix}probe`;
const livePongMessage = `${liveKeepAlivePrefix}pong`;
const liveResyncRequestMessage = `${liveKeepAlivePrefix}resync`;
const liveAckPrefix = `${liveKeepAlivePrefix}ack:`;
const legacyLivePingMessage = `${liveKeepAlivePrefix}ping`;
const liveDeviceCountPrefix = "vex-devices:";
const liveDeferredSnapshotPrefix = "vex-deferred:";
const liveDeferredAckPrefix = "vex-deferred-ack:";
const liveDeferredStatusPrefix = "vex-deferred-status:";

function setLiveSyncStatus(message: string, connected: boolean = false): void {
    core.liveSyncStatus.textContent = message;
    core.liveSyncStatus.classList.toggle("connected", connected);
}

async function getLivePeerSyncState(): Promise<LivePeerSyncState> {
    const eventId = core.state.eventId || null;
    const accessLevel = core.state.accessLevel;
    if (!eventId || !accessLevel
        || (accessLevel === "confidential" && !core.state.records.length)
        || (accessLevel === "permissive" && !core.state.teams.length)) {
        return {
            v: 1,
            deviceId: core.state.deviceId,
            eventId,
            accessLevel: null,
            proofRequired: false,
            datasetHash: null,
            inspectionHash: null,
        };
    }
    return {
        v: 1,
        deviceId: core.state.deviceId,
        eventId,
        accessLevel,
        proofRequired: core.state.liveSyncProofRequired,
        datasetHash: accessLevel === "confidential" ? await core.getDatasetHash() : null,
        inspectionHash: await core.getInspectionDatasetHash(),
    };
}

function isLivePeerSyncState(value: unknown): value is LivePeerSyncState {
    if (!value || typeof value !== "object") return false;
    const state = value as Partial<LivePeerSyncState>;
    return state.v === 1
        && typeof state.deviceId === "string"
        && state.deviceId.length > 0
        && state.deviceId.length <= 128
        && (state.eventId === null || typeof state.eventId === "string")
        && (state.eventId === null || state.eventId.length <= 128)
        && (state.accessLevel === null || state.accessLevel === "confidential" || state.accessLevel === "permissive")
        && typeof state.proofRequired === "boolean"
        && (state.datasetHash === null
            || (typeof state.datasetHash === "string" && state.datasetHash.length <= 256))
        && (state.inspectionHash === null
            || (typeof state.inspectionHash === "string" && state.inspectionHash.length <= 256))
        && (state.sessionId === undefined || typeof state.sessionId === "string");
}

function parseLivePeerSyncState(message: string): LivePeerSyncState {
    let value: unknown;
    try {
        value = JSON.parse(message.slice(liveSyncStatePrefix.length));
    } catch {
        throw new Error("The connected device sent invalid sync information.");
    }
    if (!isLivePeerSyncState(value)) throw new Error("The connected device sent invalid sync information.");
    return value;
}

function updateLivePairingPresentation(): void {
    const manual = livePairingMethod === "manual";
    core.livePairingMethod.dataset.mode = livePairingMethod;
    const signal = liveRole === LiveSyncRole.HOST
        ? core.liveHostOfferText.value
        : liveRole === LiveSyncRole.CLIENT
            ? core.liveClientAnswerText.value
            : "";
    core.liveQrPanel.hidden = liveRole === null || manual;
    core.liveScannerPanel.hidden = liveRole === null || manual;
    core.liveManualPanel.hidden = liveRole === null || !manual;
    core.liveManualPanel.dataset.layout = manual
        && liveRole === LiveSyncRole.HOST
        && Boolean(core.liveHostOfferText.value)
        ? "split"
        : "single";
    core.liveSyncCanvas.hidden = manual || !signal;
    core.liveSyncVideo.hidden = manual || liveRole === null;
    if (liveRole === LiveSyncRole.HOST) {
        core.regenerateLiveQrButton.setAttribute(
            "aria-label",
            manual ? "Generate a new offer" : "Generate new QR code",
        );
        core.regenerateLiveQrButton.title = manual ? "Generate a new offer" : "Generate new QR code";
    }
    core.liveHostOfferWrap.hidden = !manual || liveRole !== LiveSyncRole.HOST || !core.liveHostOfferText.value;
    core.liveHostAnswerForm.hidden = !manual || liveRole !== LiveSyncRole.HOST || !core.liveHostOfferText.value;
    core.liveClientOfferForm.hidden = !manual || liveRole !== LiveSyncRole.CLIENT || Boolean(core.liveClientAnswerText.value);
    core.liveClientAnswerWrap.hidden = !manual || liveRole !== LiveSyncRole.CLIENT || !core.liveClientAnswerText.value;
    renderLiveHostPeers();
}

async function applyLivePairingMethod(): Promise<void> {
    updateLivePairingPresentation();
    if (liveRole === null) return;
    if (livePairingMethod === "manual") {
        stopSyncCamera();
        updateLivePairingPresentation();
        return;
    }

    const signal = liveRole === LiveSyncRole.HOST
        ? core.liveHostOfferText.value
        : core.liveClientAnswerText.value;
    if (signal) {
        await QRCode.toCanvas(core.liveSyncCanvas, [{
            mode: "byte",
            data: decodeLiveSignalTokenBytes(signal),
        }], {
            errorCorrectionLevel: "L",
            margin: 2,
            width: 420,
        });
    }
    if (!core.liveSyncDialog.open || !liveScanRunner || (liveScanLoopActive && syncStream !== null)) return;
    await startSyncCamera(undefined, core.liveSyncVideo, core.liveCameraSelect, core.liveCameraSelectWrap, true);
    liveScanRunner();
}

function showLiveSyncNotice(
    message: string,
    state: "success" | "warning" | "info" = "success",
    icon: string = state === "success" ? "check_circle" : "info",
): void {
    core.liveSyncSuccessMessage.textContent = message;
    core.liveSyncSuccessIcon.textContent = icon;
    core.liveSyncSuccessDialog.dataset.state = state;
    if (!core.liveSyncSuccessDialog.open) core.liveSyncSuccessDialog.showModal();
}

let syncToastTimer: number | null = null;

function showSyncToast(message: string, hasOverrides: boolean = false): void {
    core.syncToastMessage.textContent = message;
    core.syncToast.classList.toggle("has-overrides", hasOverrides);
    core.syncToast.hidden = false;
    if (syncToastTimer !== null) window.clearTimeout(syncToastTimer);
    syncToastTimer = window.setTimeout(() => {
        core.syncToast.hidden = true;
        syncToastTimer = null;
    }, 7000);
}

function isSupportedSyncPayloadText(value: string): boolean {
    const raw = value.startsWith(liveSnapshotPrefix) ? value.slice(liveSnapshotPrefix.length) : value;
    let payload: unknown;
    try {
        payload = JSON.parse(raw);
    } catch {
        return false;
    }
    if (!payload || typeof payload !== "object") return false;
    const parsed = payload as Partial<core.ParsedSyncPayload>;
    return parsed.v === 6
        && (parsed.m === "confidential" || parsed.m === "permissive")
        && typeof parsed.e === "string"
        && typeof parsed.h === "string"
        && typeof parsed.s === "string";
}

function setLiveSyncIndicator(active: boolean, detail: string, deviceCount: number = 0): void {
    const canManageHostPeers = liveRole === LiveSyncRole.HOST;
    core.liveSyncIndicator.hidden = !active && !canManageHostPeers;
    const label = canManageHostPeers ? `${detail}. View connected clients.` : detail;
    core.liveSyncIndicator.setAttribute("aria-label", label);
    core.liveSyncIndicator.title = label;
    core.liveSyncDeviceCount.textContent = String(deviceCount);
}

function setDeferredSyncStatus(message: string): void {
    core.liveDeferredSyncStatus.textContent = message;
    core.liveDeferredSyncStatus.hidden = !message;
}

async function refreshDeferredSyncStatus(eventId: string = core.state.eventId): Promise<void> {
    if (!eventId) {
        setDeferredSyncStatus("");
        return;
    }
    if (liveRole === LiveSyncRole.HOST) {
        const count = await countDeferredLiveSyncSnapshots("inbox", eventId);
        setDeferredSyncStatus(count
            ? `${count} encrypted confidential update${count === 1 ? "" : "s"} waiting to be reconciled.`
            : "");
        return;
    }
    if (liveRole === LiveSyncRole.CLIENT) {
        const outboxCount = await countDeferredLiveSyncSnapshots("outbox", eventId);
        if (outboxCount) {
            setDeferredSyncStatus(
                `${outboxCount} encrypted confidential update${outboxCount === 1 ? "" : "s"} waiting to reach the host.`,
            );
            return;
        }
        const hostCount = deferredClientHostCounts.get(eventId) || 0;
        setDeferredSyncStatus(hostCount
            ? `The host is holding ${hostCount} encrypted confidential update${hostCount === 1 ? "" : "s"} for reconciliation.`
            : "");
        return;
    }
    setDeferredSyncStatus("");
}

function broadcastDeferredQueueStatus(eventId: string, pendingCount: number): void {
    if (liveRole !== LiveSyncRole.HOST) return;
    const message = liveDeferredStatusPrefix + JSON.stringify({ eventId, pendingCount });
    hostChannels.forEach((channel, session) => {
        if (channel.readyState !== "open"
            || hostPeerSyncStates.get(session)?.eventId !== eventId) return;
        channel.send(message);
    });
}

function getOpenHostChannelCount(): number {
    return [...hostChannels.values()].filter((channel) => channel.readyState === "open").length;
}

function getCurrentClientChannel(): RTCDataChannel | null {
    return clientChannel;
}

function sendClientDeviceName(channel: RTCDataChannel, allowUpdate: boolean = false): void {
    if (channel !== clientChannel || channel.readyState !== "open"
        || (clientDeviceNameSent && !allowUpdate)) return;
    try {
        channel.send(liveDeviceNamePrefix + core.state.deviceName);
        clientDeviceNameSent = true;
    } catch (nameError) {
        core.showErrorPopup(nameError instanceof Error ? nameError.message : String(nameError));
    }
}

function sendHostDeviceName(session: string, channel: RTCDataChannel): void {
    if (hostChannels.get(session) !== channel || channel.readyState !== "open") return;
    try {
        channel.send(liveDeviceNamePrefix + core.state.deviceName);
    } catch (nameError) {
        core.showErrorPopup(nameError instanceof Error ? nameError.message : String(nameError));
    }
}

function persistLiveSession(): void {
    localStorage.setItem(liveSessionStorageKey, JSON.stringify({
        v: 1,
        role: liveRole,
        hostDeviceId: liveClientHostDeviceId,
        peers: [...persistedHostPeers.values()],
    } satisfies PersistedLiveSession));
}

function rememberHostPeer(deviceId: string, deviceName?: string): PersistedHostPeer {
    const existing = persistedHostPeers.get(deviceId);
    const peer = existing || { deviceId, forcedPermissive: false };
    if (deviceName !== undefined) peer.deviceName = deviceName;
    persistedHostPeers.set(deviceId, peer);
    persistLiveSession();
    return peer;
}

function describeLivePeer(
    role: "Host" | "Client",
    deviceId: string | null | undefined,
    deviceName?: string | null,
): string {
    const identifier = deviceId ? deviceId.slice(-8) : "ID unavailable";
    return `${deviceName?.trim() || role} (${identifier})`;
}

function currentLiveStatusValues(): LiveStatusValues {
    return {
        attendance: core.state.records.map((record) => core.getAttendanceStatus(record)),
        inspection: core.getEventInspectionTeams().map((team) =>
            core.getTeamInspectionStatus(team.teamCode, team.division)
        ),
        removedStudents: core.state.records.map((record) => core.isStudentRemoved(record)),
    };
}

function isRevisionList(value: unknown, length: number): value is LiveSyncRevision[] {
    return Array.isArray(value)
        && value.length === length
        && value.every((revision) =>
            Boolean(revision)
            && Number.isSafeInteger(revision.counter)
            && revision.counter >= 0
            && typeof revision.deviceId === "string"
            && revision.deviceId.length > 0
            && revision.deviceId.length <= 128
        );
}

function isAnyRevisionList(value: unknown): value is LiveSyncRevision[] {
    return Array.isArray(value) && value.length <= 100_000 && isRevisionList(value, value.length);
}

function isPersistedLiveStatusValues(
    value: unknown,
    attendanceLength: number,
    inspectionLength: number,
    removedStudentsLength: number,
): value is LiveStatusValues {
    if (!value || typeof value !== "object") return false;
    const values = value as Partial<LiveStatusValues>;
    return Array.isArray(values.attendance)
        && values.attendance.length === attendanceLength
        && values.attendance.every(core.isAttendanceStatus)
        && Array.isArray(values.inspection)
        && values.inspection.length === inspectionLength
        && values.inspection.every((status) =>
            Object.values(core.InspectionStatus).includes(status)
        )
        && Array.isArray(values.removedStudents)
        && values.removedStudents.length === removedStudentsLength
        && values.removedStudents.every((removed) => typeof removed === "boolean");
}

function readPersistedLiveRevisions(
    key: string,
    values: LiveStatusValues,
    preserveRestrictedRevisions: boolean,
): PersistedLiveRevisions | null {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    try {
        const saved: unknown = JSON.parse(raw);
        if (saved && typeof saved === "object") {
            const state = saved as Partial<PersistedLiveRevisions>;
            const attendance = state.attendance;
            const inspection = state.inspection;
            const removedStudents = state.removedStudents;
            const hasNoRestrictedRevisionHistory = Array.isArray(attendance)
                && attendance.length === 0
                && Array.isArray(removedStudents)
                && removedStudents.length === 0;
            if (state.v !== 1 || !Number.isSafeInteger(state.counter) || (state.counter as number) < 0) {
                localStorage.removeItem(key);
                core.showErrorPopup("Saved live-sync revisions were invalid and have been cleared.");
                return null;
            }
            if (preserveRestrictedRevisions) {
                if (!isAnyRevisionList(attendance) || !isAnyRevisionList(removedStudents)) {
                    localStorage.removeItem(key);
                    core.showErrorPopup("Saved live-sync revisions were invalid and have been cleared.");
                    return null;
                }
            } else if (!hasNoRestrictedRevisionHistory
                && (!isRevisionList(attendance, values.attendance.length)
                    || !isRevisionList(removedStudents, values.removedStudents.length))) {
                localStorage.removeItem(key);
                core.showErrorPopup("Saved live-sync revisions no longer match this event and have been cleared.");
                return null;
            }
            if (!isRevisionList(inspection, values.inspection.length)) {
                localStorage.removeItem(key);
                core.showErrorPopup("Saved live-sync revisions no longer match this event and have been cleared.");
                return null;
            }
            if (!isPersistedLiveStatusValues(
                state.values,
                hasNoRestrictedRevisionHistory ? 0 : attendance.length,
                inspection.length,
                hasNoRestrictedRevisionHistory ? 0 : removedStudents.length,
            )) {
                localStorage.removeItem(key);
                core.showErrorPopup("Saved live-sync revision state was invalid and has been cleared.");
                return null;
            }
            return {
                v: 1,
                counter: state.counter as number,
                attendance: hasNoRestrictedRevisionHistory
                    ? values.attendance.map(() => ({ counter: 0, deviceId: core.state.deviceId }))
                    : attendance,
                inspection,
                removedStudents: hasNoRestrictedRevisionHistory
                    ? values.removedStudents.map(() => ({ counter: 0, deviceId: core.state.deviceId }))
                    : removedStudents,
                values: hasNoRestrictedRevisionHistory
                    ? {
                        attendance: [...values.attendance],
                        inspection: [...state.values.inspection],
                        removedStudents: [...values.removedStudents],
                    }
                    : state.values,
            };
        }
    } catch (revisionError) {
        localStorage.removeItem(key);
        core.showErrorPopup(
            `Saved live-sync revisions could not be read: ${
                revisionError instanceof Error ? revisionError.message : String(revisionError)
            }`,
        );
        return null;
    }
    localStorage.removeItem(key);
    core.showErrorPopup("Saved live-sync revisions were invalid and have been cleared.");
    return null;
}

function persistLiveRevisions(): void {
    if (!liveRevisionEventId) return;
    const currentValues = currentLiveStatusValues();
    const values: LiveStatusValues = {
        attendance: currentValues.attendance.length === liveAttendanceRevisions.length
            ? currentValues.attendance
            : livePersistedStatusValues?.attendance || [],
        inspection: currentValues.inspection,
        removedStudents: currentValues.removedStudents.length === liveRemovedStudentRevisions.length
            ? currentValues.removedStudents
            : livePersistedStatusValues?.removedStudents || [],
    };
    const state: PersistedLiveRevisions = {
        v: 1,
        counter: liveRevisionCounter,
        attendance: liveAttendanceRevisions,
        inspection: liveInspectionRevisions,
        removedStudents: liveRemovedStudentRevisions,
        values,
    };
    localStorage.setItem(`vex-live-sync-revisions-v1:${liveRevisionEventId}`, JSON.stringify(state));
    livePersistedStatusValues = {
        attendance: [...values.attendance],
        inspection: [...values.inspection],
        removedStudents: [...values.removedStudents],
    };
}

function setObservedLiveStatusValues(values: LiveStatusValues = currentLiveStatusValues()): void {
    observedLiveStatusState = {
        attendance: [...values.attendance],
        inspection: [...values.inspection],
        removedStudents: [...values.removedStudents],
    };
}

function syncLiveRevisionState(): void {
    const eventId = core.state.eventId;
    if (!eventId) return;
    const values = currentLiveStatusValues();
    const key = `vex-live-sync-revisions-v1:${eventId}`;
    const preserveRestrictedRevisions = core.state.accessLevel === "permissive";
    if (liveRevisionEventId !== eventId
        || (!preserveRestrictedRevisions && liveAttendanceRevisions.length !== values.attendance.length)
        || liveInspectionRevisions.length !== values.inspection.length
        || (!preserveRestrictedRevisions && liveRemovedStudentRevisions.length !== values.removedStudents.length)) {
        const stored = readPersistedLiveRevisions(key, values, preserveRestrictedRevisions);
        liveRevisionEventId = eventId;
        liveRevisionCounter = stored?.counter || 0;
        liveAttendanceRevisions = stored?.attendance || values.attendance.map(() => ({
            counter: 0,
            deviceId: core.state.deviceId,
        }));
        liveInspectionRevisions = stored?.inspection || values.inspection.map(() => ({
            counter: 0,
            deviceId: core.state.deviceId,
        }));
        liveRemovedStudentRevisions = stored?.removedStudents || values.removedStudents.map(() => ({
            counter: 0,
            deviceId: core.state.deviceId,
        }));
        livePersistedStatusValues = stored?.values || {
            attendance: [...values.attendance],
            inspection: [...values.inspection],
            removedStudents: [...values.removedStudents],
        };
        [
            ...liveAttendanceRevisions,
            ...liveInspectionRevisions,
            ...liveRemovedStudentRevisions,
        ].forEach((revision) => {
            liveRevisionCounter = Math.max(liveRevisionCounter, revision.counter);
        });
        setObservedLiveStatusValues(
            stored && !preserveRestrictedRevisions ? stored.values : values,
        );
        persistLiveRevisions();
    }
    if (!observedLiveStatusState) {
        setObservedLiveStatusValues(values);
        return;
    }
    if (observedLiveStatusState.attendance.length !== values.attendance.length
        || observedLiveStatusState.removedStudents.length !== values.removedStudents.length) {
        setObservedLiveStatusValues(values);
        return;
    }
    const update = <T>(current: T[], observed: T[], revisions: LiveSyncRevision[]): boolean => {
        let changed = false;
        current.forEach((value, index) => {
            if (value === observed[index]) return;
            if (liveRevisionCounter >= Number.MAX_SAFE_INTEGER) {
                throw new Error("Live-sync revision counter is exhausted.");
            }
            liveRevisionCounter += 1;
            revisions[index] = { counter: liveRevisionCounter, deviceId: core.state.deviceId };
            observed[index] = value;
            changed = true;
        });
        return changed;
    };
    const attendanceChanged = preserveRestrictedRevisions
        ? false
        : update(values.attendance, observedLiveStatusState.attendance, liveAttendanceRevisions);
    const inspectionChanged = update(
        values.inspection,
        observedLiveStatusState.inspection,
        liveInspectionRevisions,
    );
    const removedStudentsChanged = preserveRestrictedRevisions
        ? false
        : update(
            values.removedStudents,
            observedLiveStatusState.removedStudents,
            liveRemovedStudentRevisions,
        );
    const changed = attendanceChanged || inspectionChanged || removedStudentsChanged;
    if (changed) persistLiveRevisions();
}

function renderLiveHostPeers(): void {
    core.liveHostPeerPanel.hidden = liveRole !== LiveSyncRole.HOST;
    core.liveHostPeerList.replaceChildren();
    if (liveRole !== LiveSyncRole.HOST) return;

    const peers = new Map(persistedHostPeers);
    hostPeerDeviceIds.forEach((deviceId) => {
        if (!peers.has(deviceId)) peers.set(deviceId, { deviceId, forcedPermissive: false });
    });
    if (!peers.size) {
        const empty = document.createElement("li");
        empty.className = "live-host-peer-state";
        empty.textContent = "No clients have paired with this host yet.";
        core.liveHostPeerList.append(empty);
        return;
    }

    peers.forEach((peer, deviceId) => {
        const session = [...hostPeerDeviceIds.entries()]
            .find(([, activeDeviceId]) => activeDeviceId === deviceId)?.[0];
        const channel = session ? hostChannels.get(session) : null;
        const connected = channel?.readyState === "open";
        const keepAlive = session ? hostKeepAliveStates.get(session) : null;
        const responsive = connected
            && keepAlive?.lastReceivedAt !== null
            && keepAlive?.lastReceivedAt !== undefined
            && Date.now() - keepAlive.lastReceivedAt < liveKeepAliveTimeoutMs;
        const syncState = session ? hostPeerSyncStates.get(session) : null;
        const row = document.createElement("li");
        row.className = "live-host-peer-row";
        const info = document.createElement("div");
        info.className = "live-host-peer-info";
        const label = document.createElement("strong");
        label.textContent = describeLivePeer("Client", deviceId, peer.deviceName);
        const state = document.createElement("span");
        state.className = "live-host-peer-state";
        const access = peer.forcedPermissive
            ? "Permissive until password is re-entered"
            : syncState?.accessLevel || "Waiting for event access";
        const connectionStatus = responsive
            ? "Connected"
            : connected
                ? keepAlive?.lastReceivedAt === null ? "Waiting for heartbeat" : "No recent heartbeat"
                : "Needs to re-pair";
        state.textContent = `${connectionStatus} · ${access}`;
        info.append(label, state);

        const actions = document.createElement("div");
        actions.className = "live-host-peer-actions";
        if (connected) {
            const downgrade = document.createElement("button");
            downgrade.className = "action-button secondary";
            downgrade.type = "button";
            downgrade.setAttribute("aria-label", "Downgrade client to permissive sync");
            const downgradeIcon = document.createElement("span");
            downgradeIcon.className = "material-symbols-outlined";
            downgradeIcon.setAttribute("aria-hidden", "true");
            downgradeIcon.textContent = "lock";
            const downgradeLabel = document.createElement("span");
            downgradeLabel.textContent = peer.forcedPermissive ? "Waiting for password" : "Downgrade";
            downgrade.append(downgradeIcon, downgradeLabel);
            downgrade.disabled = peer.forcedPermissive || syncState?.accessLevel !== "confidential";
            downgrade.dataset.peerAction = "downgrade";
            downgrade.dataset.peerSession = session || "";
            actions.append(downgrade);

            const kick = document.createElement("button");
            kick.className = "action-button danger";
            kick.type = "button";
            kick.setAttribute("aria-label", `Kick client ${deviceId.slice(-8)}`);
            const kickIcon = document.createElement("span");
            kickIcon.className = "material-symbols-outlined";
            kickIcon.setAttribute("aria-hidden", "true");
            kickIcon.textContent = "person_remove";
            const kickLabel = document.createElement("span");
            kickLabel.textContent = "Kick";
            kick.append(kickIcon, kickLabel);
            kick.dataset.peerAction = "kick";
            kick.dataset.peerSession = session || "";
            actions.append(kick);
        }
        row.append(info, actions);
        core.liveHostPeerList.append(row);
    });
}

async function kickLiveHostPeer(session: string): Promise<void> {
    const channel = hostChannels.get(session);
    if (!channel || channel.readyState !== "open") return;
    const deviceId = hostPeerDeviceIds.get(session) || "unknown";
    const confirmed = await core.confirmPopup(
        `Disconnect ${describeLivePeer("Client", deviceId, persistedHostPeers.get(deviceId)?.deviceName)}? It can reconnect after a fresh pairing.`,
        { title: "Kick client?", confirmLabel: "Kick" },
    );
    if (!confirmed) return;
    hostPeers.get(session)?.close();
    channel.close();
}

function downgradeLiveHostPeer(session: string): void {
    const channel = hostChannels.get(session);
    const deviceId = hostPeerDeviceIds.get(session);
    if (!channel || channel.readyState !== "open" || !deviceId) return;
    const peer = rememberHostPeer(deviceId);
    peer.forcedPermissive = true;
    persistedHostPeers.set(deviceId, peer);
    persistLiveSession();
    hostPeerForcedPermissive.set(session, true);
    hostForcedPermissiveAcknowledged.delete(session);
    hostPeerAuthenticatedEvents.delete(session);
    hostAuthChallenges.delete(session);
    channel.send(liveForcePermissiveMessage);
    renderLiveHostPeers();
}

function getHeartbeatConnectedClientCount(now: number = Date.now()): number {
    const heartbeats = [...hostKeepAliveStates.entries()]
        .filter(([session]) => hostChannels.get(session)?.readyState === "open")
        .map(([, state]) => state.lastReceivedAt);
    return countRecentLiveSyncHeartbeats(heartbeats, now, liveKeepAliveTimeoutMs);
}

function broadcastLiveDeviceCount(force: boolean = false): void {
    if (liveRole !== LiveSyncRole.HOST) return;
    const now = Date.now();
    const connectedClientCount = getHeartbeatConnectedClientCount(now);
    const openHeartbeatStates = [...hostKeepAliveStates.entries()]
        .filter(([session]) => hostChannels.get(session)?.readyState === "open");
    const responsiveSessions = new Set(openHeartbeatStates
        .filter(([, state]) => countRecentLiveSyncHeartbeats(
            [state.lastReceivedAt],
            now,
            liveKeepAliveTimeoutMs,
        ) === 1)
        .map(([session]) => session));
    const presenceChanged = responsiveSessions.size !== lastResponsiveHostSessions.size
        || [...responsiveSessions].some((session) => !lastResponsiveHostSessions.has(session));
    if (presenceChanged) {
        lastResponsiveHostSessions = responsiveSessions;
        renderLiveHostPeers();
    }
    const count = connectedClientCount + 1;
    if (!connectedClientCount) {
        setLiveSyncStatus("Live sync disconnected");
        setLiveSyncIndicator(false, "Live sync inactive");
    } else {
        const status = `Live host: ${connectedClientCount} client${connectedClientCount === 1 ? "" : "s"} connected`;
        setLiveSyncStatus(status, true);
        setLiveSyncIndicator(
            true,
            `${count} device${count === 1 ? "" : "s"} connected`,
            count,
        );
    }
    if (!force && lastBroadcastLiveDeviceCount === count) return;
    lastBroadcastLiveDeviceCount = count;
    hostChannels.forEach((channel) => {
        if (channel.readyState === "open") channel.send(liveDeviceCountPrefix + count);
    });
}

function clearHostKeepAliveState(session: string): void {
    const state = hostKeepAliveStates.get(session);
    if (!state) return;
    if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    hostKeepAliveStates.delete(session);
}

function recordHostKeepAlive(session: string): void {
    const state = hostKeepAliveStates.get(session);
    if (!state) return;
    state.lastReceivedAt = Date.now();
    state.probeAttempts = 0;
    if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    state.probeTimer = null;
    broadcastLiveDeviceCount();
}

function sendHostKeepAliveProbe(session: string, state: HostKeepAliveState): void {
    const channel = hostChannels.get(session);
    if (!channel || channel.readyState !== "open") {
        clearHostKeepAliveState(session);
        return;
    }
    state.probeAttempts += 1;
    channel.send(liveProbeMessage);
    state.probeTimer = window.setTimeout(() => {
        state.probeTimer = null;
        if (channel.readyState !== "open") {
            clearHostKeepAliveState(session);
            return;
        }
        if (state.probeAttempts < 2) {
            sendHostKeepAliveProbe(session, state);
            return;
        }
        clearHostKeepAliveState(session);
        hostPeers.get(session)?.close();
        channel.close();
    }, liveKeepAliveProbeTimeoutMs);
}

function startLiveKeepAlive(): void {
    if (liveRole === LiveSyncRole.HOST) {
        if (liveHostKeepAliveTimer !== null) return;
        liveHostKeepAliveTimer = window.setInterval(() => {
            const now = Date.now();
            hostKeepAliveStates.forEach((state, session) => {
                const lastActivityAt = state.lastReceivedAt ?? state.connectedAt;
                if (state.probeTimer !== null || now - lastActivityAt < liveKeepAliveTimeoutMs) return;
                sendHostKeepAliveProbe(session, state);
            });
            broadcastLiveDeviceCount();
        }, liveKeepAliveCheckIntervalMs);
    } else {
        if (liveClientHeartbeatTimer !== null) return;
        liveClientHeartbeatTimer = window.setInterval(() => {
            if (clientChannel?.readyState !== "open") return;
            clientChannel.send(liveHeartbeatMessage);
            void resendDeferredSnapshots(clientChannel).catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
        }, liveKeepAliveIntervalMs);
    }
}

function stopLiveKeepAlive(): void {
    if (liveClientHeartbeatTimer !== null) {
        window.clearInterval(liveClientHeartbeatTimer);
        liveClientHeartbeatTimer = null;
    }
    if (liveHostKeepAliveTimer !== null) {
        window.clearInterval(liveHostKeepAliveTimer);
        liveHostKeepAliveTimer = null;
    }
}

async function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
    if (peer.iceGatheringState === "complete") return;
    await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(() => resolve(), 2500);
        const checkComplete = (): void => {
            if (peer.iceGatheringState !== "complete") return;
            window.clearTimeout(timeout);
            peer.removeEventListener("icegatheringstatechange", checkComplete);
            resolve();
        };
        peer.addEventListener("icegatheringstatechange", checkComplete);
    });
}

function getLivePeerRole(peer: RTCPeerConnection): void {
    peer.addEventListener("connectionstatechange", () => {
        if (peer.connectionState === "connected") {
            const message = liveRole === LiveSyncRole.HOST ? "Live host connected" : "Connected to live host";
            setLiveSyncStatus(message, true);
            if (liveRole === LiveSyncRole.HOST) {
                broadcastLiveDeviceCount(true);
            } else {
                const count = liveClientDeviceCount || 1;
                setLiveSyncIndicator(true, `${count} device${count === 1 ? "" : "s"} connected`, count);
            }
            showLiveSyncNotice(message);
            startLiveKeepAlive();
        } else if (peer.connectionState === "disconnected"
            || peer.connectionState === "failed"
            || peer.connectionState === "closed") {
            if (liveRole === LiveSyncRole.HOST) {
                broadcastLiveDeviceCount(true);
                if (!getOpenHostChannelCount()) stopLiveKeepAlive();
            } else {
                setLiveSyncStatus("Live sync disconnected");
                setLiveSyncIndicator(false, "Live sync inactive");
                stopLiveKeepAlive();
            }
            if (liveRole === LiveSyncRole.CLIENT
                && (peer.connectionState === "failed" || peer.connectionState === "closed")) {
                const channel = getCurrentClientChannel();
                if (channel && !intentionallyClosedLiveChannels.has(channel)
                    && channel.readyState !== "closed") channel.close();
            }
        }
    });
}

async function createPeerSnapshot(
    localState: LivePeerSyncState,
    remoteState: LivePeerSyncState,
    forcePermissive: boolean = false,
): Promise<string | null> {
    const dataTier = forcePermissive
        && localState.eventId === remoteState.eventId
        && localState.inspectionHash
        && localState.inspectionHash === remoteState.inspectionHash
        ? "permissive"
        : getLiveSyncDataTier(localState, remoteState);
    if (!dataTier) return null;
    if (core.state.eventId !== localState.eventId || core.state.accessLevel !== localState.accessLevel) return null;
    const snapshot = JSON.parse(await createSyncPayload()) as core.SyncPayload;
    if (snapshot.e !== localState.eventId) return null;
    if (dataTier === "confidential"
        && (snapshot.m !== "confidential" || snapshot.h !== localState.datasetHash)) return null;
    if (dataTier === "permissive"
        && snapshot.m === "permissive"
        && snapshot.h !== localState.inspectionHash) return null;
    let peerSnapshot = snapshot;
    if (dataTier === "permissive" && snapshot.m === "confidential") {
        if (!localState.inspectionHash) return null;
        peerSnapshot = createPermissiveLiveSnapshot(snapshot, localState.inspectionHash);
    }
    return JSON.stringify(peerSnapshot);
}

function addLiveSnapshotMetadata(raw: string, sequence: number): string {
    syncLiveRevisionState();
    const snapshot = JSON.parse(raw) as core.SyncPayload;
    const revisions: LiveSyncStatusRevisions = snapshot.m === "permissive"
        ? {
            attendance: [],
            inspection: liveInspectionRevisions,
            removedStudents: [],
        }
        : {
            attendance: liveAttendanceRevisions,
            inspection: liveInspectionRevisions,
            removedStudents: liveRemovedStudentRevisions,
        };
    const live: LiveSyncMetadata = {
        sequence,
        revisions: encodeLiveSyncRevisions(revisions, core.state.deviceId),
    };
    snapshot.live = live;
    return JSON.stringify(snapshot);
}

async function createAndSendDeferredSnapshot(
    channel: RTCDataChannel,
    localState: LivePeerSyncState,
    remoteState: LivePeerSyncState,
    sequence: number,
): Promise<void> {
    if (localState.accessLevel !== "confidential"
        || remoteState.accessLevel !== "permissive"
        || !localState.eventId
        || localState.eventId !== remoteState.eventId
        || !localState.datasetHash
        || !localState.inspectionHash
        || localState.inspectionHash !== remoteState.inspectionHash
        || !remoteState.sessionId) return;
    const key = core.state.liveSyncDeferredKey;
    if (!key) {
        if (!deferredKeyWarningEvents.has(localState.eventId)) {
            deferredKeyWarningEvents.add(localState.eventId);
            core.showErrorPopup(
                "Confidential changes cannot be queued safely because this event has no encrypted confidential key.",
            );
        }
        return;
    }
    const snapshot = await createSyncPayload();
    const parsed = JSON.parse(snapshot) as core.SyncPayload;
    if (parsed.m !== "confidential" || parsed.h !== localState.datasetHash) return;
    const metadata = {
        v: 1 as const,
        id: createDeferredLiveSyncEnvelopeId(
            localState.eventId,
            localState.deviceId,
            remoteState.deviceId,
            remoteState.sessionId,
        ),
        eventId: localState.eventId,
        datasetHash: localState.datasetHash,
        senderDeviceId: localState.deviceId,
        recipientDeviceId: remoteState.deviceId,
        hostSessionId: remoteState.sessionId,
        sequence,
    };
    const envelope = await encryptDeferredLiveSyncSnapshot(
        addLiveSnapshotMetadata(snapshot, sequence),
        key,
        metadata,
    );
    await saveDeferredLiveSyncSnapshot("outbox", envelope);
    if (channel !== clientChannel
        || channel.readyState !== "open"
        || core.state.eventId !== localState.eventId
        || core.state.accessLevel !== "confidential"
        || core.state.liveSyncDeferredKey !== key
        || clientHostSyncState !== remoteState) return;
    channel.send(liveDeferredSnapshotPrefix + JSON.stringify(envelope));
    await refreshDeferredSyncStatus(localState.eventId);
}

async function resendDeferredSnapshots(channel: RTCDataChannel): Promise<void> {
    const remoteState = clientHostSyncState;
    if (!remoteState || channel !== clientChannel || channel.readyState !== "open") return;
    const eventIds = new Set(core.events.map((event) => event.id));
    if (core.state.eventId) eventIds.add(core.state.eventId);
    for (const eventId of eventIds) {
        const envelopes = await listDeferredLiveSyncSnapshots(
            "outbox",
            eventId,
            remoteState.deviceId,
        );
        for (const envelope of envelopes) {
            if (channel !== clientChannel || channel.readyState !== "open") return;
            channel.send(liveDeferredSnapshotPrefix + JSON.stringify(envelope));
        }
    }
    await refreshDeferredSyncStatus();
}

async function handleDeferredSnapshotMessage(
    session: string,
    channel: RTCDataChannel,
    raw: string,
): Promise<void> {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("The connected device sent an invalid deferred update.");
    }
    if (!isDeferredLiveSyncEnvelope(value)) {
        throw new Error("The connected device sent an invalid deferred update.");
    }
    const envelope: DeferredLiveSyncEnvelope = value;
    const remoteState = hostPeerSyncStates.get(session);
    if (!remoteState
        || channel !== hostChannels.get(session)
        || channel.readyState !== "open"
        || remoteState.deviceId !== envelope.senderDeviceId
        || remoteState.datasetHash !== envelope.datasetHash
        || envelope.recipientDeviceId !== core.state.deviceId
        || !core.events.some((event) => event.id === envelope.eventId)) {
        throw new Error("The deferred update does not match this connected device or event.");
    }
    const existing = (await listDeferredLiveSyncSnapshots("inbox", envelope.eventId))
        .find((storedEnvelope) => storedEnvelope.id === envelope.id);
    if (!existing || envelope.sequence > existing.sequence) {
        failedDeferredSnapshotIds.delete(envelope.id);
    }
    await saveDeferredLiveSyncSnapshot("inbox", envelope);
    const pendingCount = await countDeferredLiveSyncSnapshots("inbox", envelope.eventId);
    channel.send(liveDeferredAckPrefix + JSON.stringify({
        id: envelope.id,
        eventId: envelope.eventId,
        pendingCount,
    }));
    broadcastDeferredQueueStatus(envelope.eventId, pendingCount);
    if (core.state.eventId === envelope.eventId
        && core.state.accessLevel === "confidential"
        && core.state.liveSyncDeferredKey) {
        await reconcileDeferredLiveSync(envelope.eventId);
    } else if (core.state.eventId === envelope.eventId) {
        await refreshDeferredSyncStatus(envelope.eventId);
    }
}

async function handleDeferredSnapshotAck(raw: string): Promise<void> {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("The live-sync host sent an invalid deferred-update acknowledgement.");
    }
    if (!value || typeof value !== "object") {
        throw new Error("The live-sync host sent an invalid deferred-update acknowledgement.");
    }
    const acknowledgement = value as { id?: unknown; eventId?: unknown; pendingCount?: unknown };
    if (typeof acknowledgement.id !== "string"
        || typeof acknowledgement.eventId !== "string"
        || !Number.isSafeInteger(acknowledgement.pendingCount)
        || (acknowledgement.pendingCount as number) < 0
        || (acknowledgement.pendingCount as number) > 256) {
        throw new Error("The live-sync host sent an invalid deferred-update acknowledgement.");
    }
    const remoteState = clientHostSyncState;
    if (!remoteState || acknowledgement.eventId !== remoteState.eventId) return;
    const pendingEnvelopes = await listDeferredLiveSyncSnapshots(
        "outbox",
        acknowledgement.eventId,
        remoteState.deviceId,
    );
    if (!pendingEnvelopes.some((envelope) => envelope.id === acknowledgement.id)) return;
    await deleteDeferredLiveSyncSnapshot("outbox", acknowledgement.id);
    await refreshDeferredSyncStatus(acknowledgement.eventId);
}

async function handleDeferredQueueStatus(raw: string): Promise<void> {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("The live-sync host sent an invalid deferred-update status.");
    }
    if (!value || typeof value !== "object") {
        throw new Error("The live-sync host sent an invalid deferred-update status.");
    }
    const status = value as { eventId?: unknown; pendingCount?: unknown };
    if (typeof status.eventId !== "string"
        || !Number.isSafeInteger(status.pendingCount)
        || (status.pendingCount as number) < 0
        || (status.pendingCount as number) > 256) {
        throw new Error("The live-sync host sent an invalid deferred-update status.");
    }
    if (clientHostSyncState?.eventId !== status.eventId) return;
    deferredClientHostCounts.set(status.eventId, status.pendingCount as number);
    await refreshDeferredSyncStatus(status.eventId);
}

function isLiveSyncRevisionEntries(
    value: unknown,
    itemCount: number,
    deviceCount: number,
): value is LiveSyncMetadata["revisions"]["attendance"] {
    if (!Array.isArray(value)) return false;
    const seen = new Set<number>();
    return value.every((entry) => {
        if (!Array.isArray(entry) || entry.length !== 3) return false;
        const [index, counter, deviceIndex] = entry;
        if (!Number.isSafeInteger(index) || index < 0 || index >= itemCount
            || !Number.isSafeInteger(counter) || counter < 0
            || !Number.isSafeInteger(deviceIndex) || deviceIndex < 0 || deviceIndex >= deviceCount
            || seen.has(index)) return false;
        seen.add(index);
        return true;
    });
}

function isLiveSyncMetadata(value: unknown, accessLevel: core.AccessLevel): value is LiveSyncMetadata {
    if (!value || typeof value !== "object") return false;
    const metadata = value as Partial<LiveSyncMetadata>;
    const revisions = metadata.revisions;
    if (!Number.isSafeInteger(metadata.sequence) || (metadata.sequence as number) < 1
        || !revisions || typeof revisions !== "object"
        || typeof revisions.defaultDeviceId !== "string"
        || !revisions.defaultDeviceId
        || revisions.defaultDeviceId.length > 128
        || !Array.isArray(revisions.devices)
        || !revisions.devices.every((deviceId) =>
            typeof deviceId === "string" && deviceId.length > 0 && deviceId.length <= 128
        )) return false;
    const attendanceCount = accessLevel === "confidential" ? core.state.records.length : 0;
    const removedStudentCount = accessLevel === "confidential" ? core.state.records.length : 0;
    return isLiveSyncRevisionEntries(revisions.attendance, attendanceCount, revisions.devices.length)
        && isLiveSyncRevisionEntries(
            revisions.inspection,
            core.getEventInspectionTeams().length,
            revisions.devices.length,
        )
        && isLiveSyncRevisionEntries(revisions.removedStudents, removedStudentCount, revisions.devices.length);
}

type LiveAuthMessage = {
    eventId: string;
    sessionId: string;
    challenge: string;
    proof?: string;
};

function parseLiveAuthMessage(raw: string, prefix: string): LiveAuthMessage {
    let value: unknown;
    try {
        value = JSON.parse(raw.slice(prefix.length));
    } catch {
        throw new Error("The connected device sent invalid authentication data.");
    }
    if (!value || typeof value !== "object") {
        throw new Error("The connected device sent invalid authentication data.");
    }
    const message = value as Partial<LiveAuthMessage>;
    if (typeof message.eventId !== "string"
        || message.eventId.length > 128
        || typeof message.sessionId !== "string"
        || message.sessionId.length > 128
        || typeof message.challenge !== "string"
        || !/^[A-Za-z0-9_-]{32}$/.test(message.challenge)
        || (message.proof !== undefined
            && (typeof message.proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(message.proof)))) {
        throw new Error("The connected device sent invalid authentication data.");
    }
    return message as LiveAuthMessage;
}

function createLiveAuthChallenge(eventId: string, sessionId: string): LiveAuthMessage {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    const challenge = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return { eventId, sessionId, challenge };
}

function livePeerRequiresProof(local: LivePeerSyncState, remote: LivePeerSyncState): boolean {
    return local.accessLevel === "confidential"
        && remote.accessLevel === "confidential"
        && local.eventId !== null
        && local.eventId === remote.eventId
        && (local.proofRequired || remote.proofRequired);
}

async function sendClientAuthChallenge(): Promise<void> {
    const channel = clientChannel;
    const remoteState = clientHostSyncState;
    const sessionId = remoteState?.sessionId;
    const eventId = remoteState?.eventId;
    if (!channel || channel.readyState !== "open" || !sessionId || !eventId
        || core.state.accessLevel !== "confidential" || !core.state.liveSyncProofKey
        || !remoteState?.proofRequired || !core.state.liveSyncProofRequired
        || clientAuthenticatedEvent === eventId) return;
    if (clientAuthChallenge?.eventId === eventId && clientAuthChallenge.sessionId === sessionId) return;
    const challenge = createLiveAuthChallenge(eventId, sessionId);
    clientAuthChallenge = challenge;
    channel.send(liveAuthChallengePrefix + JSON.stringify(challenge));
}

async function answerLiveAuthChallenge(
    channel: RTCDataChannel,
    challenge: LiveAuthMessage,
    isCurrent: () => boolean,
): Promise<void> {
    const key = core.state.liveSyncProofKey;
    if (!key || !core.state.liveSyncProofRequired
        || core.state.accessLevel !== "confidential"
        || core.state.eventId !== challenge.eventId
        || channel.readyState !== "open") return;
    const proof = await createLiveSyncProof(
        key,
        challenge.eventId,
        challenge.sessionId,
        challenge.challenge,
    );
    if (!isCurrent() || channel.readyState !== "open"
        || core.state.liveSyncProofKey !== key
        || !core.state.liveSyncProofRequired
        || core.state.accessLevel !== "confidential") return;
    channel.send(liveAuthResponsePrefix + JSON.stringify({ ...challenge, proof }));
}

async function syncLiveHostPeer(session: string): Promise<void> {
    const channel = hostChannels.get(session);
    if (!channel || channel.readyState !== "open") return;
    const localState = await getLivePeerSyncState();
    const localStateText = JSON.stringify({ ...localState, sessionId: session });
    if (hostPeerStateAnnouncements.get(session) !== localStateText) {
        channel.send(liveSyncStatePrefix + localStateText);
        hostPeerStateAnnouncements.set(session, localStateText);
    }
    const remoteState = hostPeerSyncStates.get(session);
    if (!remoteState || core.syncRuntime.liveApplyingSnapshot) return;
    const requiresProof = livePeerRequiresProof(localState, remoteState);
    if (requiresProof && localState.proofRequired && remoteState.proofRequired) {
        if (hostPeerAuthenticatedEvents.get(session) !== localState.eventId) {
            const existing = hostAuthChallenges.get(session);
            const challenge = existing?.eventId === localState.eventId
                ? existing
                : createLiveAuthChallenge(localState.eventId!, session);
            hostAuthChallenges.set(session, challenge);
            channel.send(liveAuthChallengePrefix + JSON.stringify(challenge));
        }
    }
    const isAuthenticated = !requiresProof
        || (!localState.proofRequired && !remoteState.proofRequired)
        || hostPeerAuthenticatedEvents.get(session) === localState.eventId;
    const snapshot = await createPeerSnapshot(
        localState,
        remoteState,
        hostPeerForcedPermissive.get(session) === true || (requiresProof && !isAuthenticated),
    );
    if (snapshot) {
        if (hostChannels.get(session) !== channel
            || core.state.eventId !== localState.eventId
            || core.state.accessLevel !== localState.accessLevel) return;
        const snapshotTier = (JSON.parse(snapshot) as core.SyncPayload).m;
        if ((hostPeerForcedPermissive.get(session) === true
                || (requiresProof && hostPeerAuthenticatedEvents.get(session) !== localState.eventId))
            && snapshotTier !== "permissive") return;
        const sequence = (hostSendSequences.get(session) || 0) + 1;
        channel.send(liveSnapshotPrefix + addLiveSnapshotMetadata(snapshot, sequence));
        hostSendSequences.set(session, sequence);
    }
}

function syncLiveClientPeer(): Promise<void> {
    const currentSync = clientSyncQueue.then(syncLiveClientPeerOnce);
    clientSyncQueue = currentSync.catch(() => { });
    return currentSync;
}

async function syncLiveClientPeerOnce(): Promise<void> {
    const channel = clientChannel;
    if (channel?.readyState !== "open") return;
    const remoteState = clientHostSyncState;
    const localState = await getLivePeerSyncState();
    const localStateText = JSON.stringify(localState);
    if (clientSyncStateAnnouncement !== localStateText) {
        channel.send(liveSyncStatePrefix + localStateText);
        clientSyncStateAnnouncement = localStateText;
    }
    if (!remoteState || core.syncRuntime.liveApplyingSnapshot) return;
    await sendClientAuthChallenge();
    const requiresProof = livePeerRequiresProof(localState, remoteState);
    const isAuthenticated = !requiresProof
        || (!localState.proofRequired && !remoteState.proofRequired)
        || clientAuthenticatedEvent === localState.eventId;
    const snapshot = await createPeerSnapshot(localState, remoteState, requiresProof && !isAuthenticated);
    if (snapshot) {
        if (clientChannel !== channel
            || core.state.eventId !== localState.eventId
            || core.state.accessLevel !== localState.accessLevel) return;
        const snapshotTier = (JSON.parse(snapshot) as core.SyncPayload).m;
        if (requiresProof && clientAuthenticatedEvent !== localState.eventId
            && snapshotTier !== "permissive") return;
        const sequence = clientSendSequence + 1;
        await createAndSendDeferredSnapshot(channel, localState, remoteState, sequence);
        if (clientChannel !== channel
            || channel.readyState !== "open"
            || core.state.eventId !== localState.eventId
            || core.state.accessLevel !== localState.accessLevel
            || clientHostSyncState !== remoteState) return;
        channel.send(liveSnapshotPrefix + addLiveSnapshotMetadata(snapshot, sequence));
        clientSendSequence = sequence;
    }
    if (clientSendSequence === 0) sendClientDeviceName(channel);
}

async function handleHostAuthMessage(session: string, channel: RTCDataChannel, message: string): Promise<boolean> {
    if (message.startsWith(liveAuthChallengePrefix)) {
        const challenge = parseLiveAuthMessage(message, liveAuthChallengePrefix);
        if (challenge.sessionId !== session) return true;
        await answerLiveAuthChallenge(
            channel,
            challenge,
            () => hostChannels.get(session) === channel,
        );
        return true;
    }
    if (!message.startsWith(liveAuthResponsePrefix)) return false;
    const response = parseLiveAuthMessage(message, liveAuthResponsePrefix);
    const expected = hostAuthChallenges.get(session);
    const key = core.state.liveSyncProofKey;
    if (!expected || !key || response.sessionId !== session
        || response.eventId !== expected.eventId
        || response.challenge !== expected.challenge
        || !response.proof
        || core.state.eventId !== expected.eventId
        || !core.state.liveSyncProofRequired) return true;
    const valid = await verifyLiveSyncProof(
        key,
        response.eventId,
        response.sessionId,
        response.challenge,
        response.proof,
    );
    if (!valid || hostChannels.get(session) !== channel
        || hostAuthChallenges.get(session) !== expected) return true;
    hostAuthChallenges.delete(session);
    hostPeerAuthenticatedEvents.set(session, response.eventId);
    const deviceId = hostPeerDeviceIds.get(session);
    if (deviceId) {
        const peer = rememberHostPeer(deviceId);
        if (peer.forcedPermissive) {
            peer.forcedPermissive = false;
            persistedHostPeers.set(deviceId, peer);
            hostPeerForcedPermissive.set(session, false);
            hostForcedPermissiveAcknowledged.delete(session);
            persistLiveSession();
        }
    }
    renderLiveHostPeers();
    await syncLiveHostPeer(session);
    return true;
}

async function handleClientAuthMessage(channel: RTCDataChannel, message: string): Promise<boolean> {
    if (message.startsWith(liveAuthChallengePrefix)) {
        const challenge = parseLiveAuthMessage(message, liveAuthChallengePrefix);
        if (clientChannel !== channel || !clientHostSyncState
            || challenge.eventId !== clientHostSyncState.eventId
            || challenge.sessionId !== clientHostSyncState.sessionId) return true;
        await answerLiveAuthChallenge(channel, challenge, () => clientChannel === channel);
        await sendClientAuthChallenge();
        return true;
    }
    if (!message.startsWith(liveAuthResponsePrefix)) return false;
    const response = parseLiveAuthMessage(message, liveAuthResponsePrefix);
    const expected = clientAuthChallenge;
    const key = core.state.liveSyncProofKey;
    if (!expected || !key || response.eventId !== expected.eventId
        || response.sessionId !== expected.sessionId
        || response.challenge !== expected.challenge
        || !response.proof
        || core.state.eventId !== expected.eventId
        || !core.state.liveSyncProofRequired) return true;
    const valid = await verifyLiveSyncProof(
        key,
        response.eventId,
        response.sessionId,
        response.challenge,
        response.proof,
    );
    if (!valid || clientChannel !== channel || clientAuthChallenge !== expected) return true;
    clientAuthChallenge = null;
    clientAuthenticatedEvent = response.eventId;
    await syncLiveClientPeer();
    return true;
}

async function broadcastLiveSnapshot(): Promise<void> {
    if (core.syncRuntime.liveApplyingSnapshot || liveRole === null) return;
    if (liveRole === LiveSyncRole.HOST) {
        await Promise.all([...hostChannels.keys()].map((session) => syncLiveHostPeer(session)));
    } else {
        await syncLiveClientPeer();
    }
}

async function receiveLiveSnapshot(
    raw: string,
    remoteState?: LivePeerSyncState,
    hostSession?: string,
    isCurrent: () => boolean = () => true,
    channel?: RTCDataChannel,
): Promise<void> {
    if (!isCurrent()) return;
    core.syncRuntime.liveApplyingSnapshot = true;
    let snapshotHandled = false;
    let receivedSequence: number | null = null;
    const initialSnapshot = hostSession
        ? hostInitialSnapshotPending.has(hostSession)
        : liveInitialSnapshotPending;
    try {
        const payload = JSON.parse(raw) as core.ParsedSyncPayload;
        const peerState = remoteState || clientHostSyncState;
        if (!peerState || !payload.e || payload.e !== core.state.eventId) return;
        if ((payload.m !== "permissive" && payload.m !== "confidential")
            || !isLiveSyncMetadata(payload.live, payload.m)) {
            throw new Error("The connected device sent invalid live-sync revisions.");
        }
        const sequence = payload.live.sequence;
        receivedSequence = sequence;
        const lastSequence = hostSession
            ? hostReceiveSequences.get(hostSession) || 0
            : clientReceiveSequence;
        if (sequence <= lastSequence) {
            if (channel?.readyState === "open") channel.send(liveAckPrefix + sequence);
            return;
        }
        if (sequence > lastSequence + 1 && channel?.readyState === "open") {
            channel.send(liveResyncRequestMessage);
        }
        const localState = await getLivePeerSyncState();
        if (!isCurrent()) return;
        if (payload.m === "confidential" && hostSession) {
            if (hostPeerForcedPermissive.get(hostSession)) return;
            if (livePeerRequiresProof(localState, peerState)
                && hostPeerAuthenticatedEvents.get(hostSession) !== localState.eventId) return;
        }
        const dataTier = getLiveSyncDataTier(localState, peerState);
        const validPermissiveFallback = payload.m === "permissive"
            && localState.inspectionHash
            && localState.inspectionHash === peerState.inspectionHash;
        if (!dataTier || (payload.m !== dataTier && !validPermissiveFallback)) return;
        if (payload.m === "permissive" || (initialSnapshot && liveRole === LiveSyncRole.HOST)) {
            await applySyncPayload(raw, initialSnapshot, true, isCurrent);
        } else {
            await applyLiveSnapshot(
                raw,
                true,
                initialSnapshot && liveRole === LiveSyncRole.CLIENT,
                isCurrent,
            );
        }
        if (!isCurrent()) return;
        snapshotHandled = true;
        if (channel?.readyState === "open") channel.send(liveAckPrefix + sequence);
    } finally {
        core.syncRuntime.liveApplyingSnapshot = false;
        if (snapshotHandled) {
            if (hostSession) {
                hostInitialSnapshotPending.delete(hostSession);
                if (receivedSequence !== null) hostReceiveSequences.set(hostSession, receivedSequence);
            } else {
                liveInitialSnapshotPending = false;
                if (receivedSequence !== null) clientReceiveSequence = receivedSequence;
            }
        }
    }
    if (liveRole === LiveSyncRole.HOST) {
        await Promise.all([...hostChannels.keys()].map((session) => syncLiveHostPeer(session)));
    }
}

function queueLiveSnapshot(
    raw: string,
    remoteState: LivePeerSyncState | undefined,
    isCurrent: () => boolean,
    hostSession?: string,
    channel?: RTCDataChannel,
): void {
    void serializeLiveSnapshotTask(async () => {
        if (!isCurrent()) return;
        await receiveLiveSnapshot(raw, remoteState, hostSession, isCurrent, channel);
    }).catch((syncError) => {
        if (isCurrent()) {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        }
    });
}

function serializeLiveSnapshotTask(task: () => Promise<void>): Promise<void> {
    const nextTask = liveSnapshotReceiveQueue.then(task);
    liveSnapshotReceiveQueue = nextTask.catch(() => { });
    return nextTask;
}

const failedDeferredSnapshotIds = new Set<string>();

async function reconcileDeferredLiveSyncNow(eventId: string): Promise<void> {
    const key = core.state.liveSyncDeferredKey;
    if (liveRole !== LiveSyncRole.HOST
        || core.state.eventId !== eventId
        || core.state.accessLevel !== "confidential"
        || !key) return;
    const envelopes = await listDeferredLiveSyncSnapshots("inbox", eventId);
    let appliedCount = 0;
    core.syncRuntime.liveApplyingSnapshot = true;
    try {
        for (const envelope of envelopes) {
            if (liveRole !== LiveSyncRole.HOST
                || core.state.eventId !== eventId
                || core.state.accessLevel !== "confidential"
                || core.state.liveSyncDeferredKey !== key) return;
            if (failedDeferredSnapshotIds.has(envelope.id)) continue;
            try {
                const raw = await decryptDeferredLiveSyncSnapshot(envelope, key);
                if (liveRole !== LiveSyncRole.HOST
                    || core.state.eventId !== eventId
                    || core.state.accessLevel !== "confidential"
                    || core.state.liveSyncDeferredKey !== key) return;
                const payload = JSON.parse(raw) as core.ParsedSyncPayload;
                if (payload.v !== 6
                    || payload.m !== "confidential"
                    || payload.e !== envelope.eventId
                    || payload.h !== envelope.datasetHash
                    || envelope.recipientDeviceId !== core.state.deviceId
                    || !payload.d
                    || payload.d.id !== envelope.senderDeviceId
                    || payload.d.role !== "device"
                    || !isLiveSyncMetadata(payload.live, "confidential")
                    || payload.live.sequence !== envelope.sequence) {
                    throw new Error("The encrypted update metadata does not match its snapshot.");
                }
                await applyLiveSnapshot(
                    raw,
                    false,
                    false,
                    () => liveRole === LiveSyncRole.HOST
                        && core.state.eventId === eventId
                        && core.state.accessLevel === "confidential"
                        && core.state.liveSyncDeferredKey === key,
                );
                if (liveRole !== LiveSyncRole.HOST
                    || core.state.eventId !== eventId
                    || core.state.accessLevel !== "confidential"
                    || core.state.liveSyncDeferredKey !== key) return;
                await deleteDeferredLiveSyncSnapshot("inbox", envelope.id);
                failedDeferredSnapshotIds.delete(envelope.id);
                appliedCount += 1;
            } catch (syncError) {
                failedDeferredSnapshotIds.add(envelope.id);
                core.showErrorPopup(
                    `A queued confidential update could not be reconciled and remains encrypted: ${
                        syncError instanceof Error ? syncError.message : String(syncError)
                    }`,
                );
            }
        }
    } finally {
        core.syncRuntime.liveApplyingSnapshot = false;
    }
    const pendingCount = await countDeferredLiveSyncSnapshots("inbox", eventId);
    if (core.state.eventId === eventId) {
        await refreshDeferredSyncStatus(eventId);
        broadcastDeferredQueueStatus(eventId, pendingCount);
    }
    if (appliedCount
        && liveRole === LiveSyncRole.HOST
        && core.state.eventId === eventId
        && core.state.accessLevel === "confidential") {
        await broadcastLiveSnapshot();
    }
}

function reconcileDeferredLiveSync(eventId: string): Promise<void> {
    return serializeLiveSnapshotTask(() => reconcileDeferredLiveSyncNow(eventId));
}

function configureHostChannel(session: string, channel: RTCDataChannel): void {
    let channelWasConnected = false;
    hostChannels.set(session, channel);
    channel.addEventListener("open", () => {
        channelWasConnected = true;
        hostSendSequences.set(session, 0);
        hostReceiveSequences.set(session, 0);
        hostAcknowledgedSequences.set(session, 0);
        const connectedAt = Date.now();
        hostKeepAliveStates.set(session, {
            connectedAt,
            lastReceivedAt: null,
            probeAttempts: 0,
            probeTimer: null,
        });
        const connectedClientCount = getOpenHostChannelCount();
        const message = `Live host: ${connectedClientCount} device${connectedClientCount === 1 ? "" : "s"} connected`;
        setLiveSyncStatus(message, true);
        broadcastLiveDeviceCount(true);
        hostInitialSnapshotPending.add(session);
        startLiveKeepAlive();
        void broadcastLiveSnapshot().catch((syncError) => {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        });
        void createLiveHostOffer().catch((liveError) => {
            core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
        });
    });
    channel.addEventListener("close", () => {
        const deviceId = hostPeerDeviceIds.get(session);
        const deviceName = deviceId ? persistedHostPeers.get(deviceId)?.deviceName : undefined;
        hostChannels.delete(session);
        hostPeers.delete(session);
        hostPeerSyncStates.delete(session);
        hostPeerStateAnnouncements.delete(session);
        hostPeerDeviceIds.delete(session);
        hostPeerNamesAnnounced.delete(session);
        hostPeerForcedPermissive.delete(session);
        hostForcedPermissiveAcknowledged.delete(session);
        hostPeerAuthenticatedEvents.delete(session);
        hostAuthChallenges.delete(session);
        hostInitialSnapshotPending.delete(session);
        hostSendSequences.delete(session);
        hostReceiveSequences.delete(session);
        hostAcknowledgedSequences.delete(session);
        if (pendingHostOfferSession === session) pendingHostOfferSession = null;
        clearHostKeepAliveState(session);
        broadcastLiveDeviceCount(true);
        renderLiveHostPeers();
        if (!getOpenHostChannelCount()) stopLiveKeepAlive();
        if (channelWasConnected && !intentionallyClosedLiveChannels.has(channel)) {
            showLiveSyncNotice(
                `${describeLivePeer("Client", deviceId, deviceName)} disconnected from live sync.`,
                "warning",
                "link_off",
            );
        }
    });
    channel.addEventListener("message", (event) => {
        const message = String(event.data);
        if (message.startsWith(liveAuthChallengePrefix) || message.startsWith(liveAuthResponsePrefix)) {
            void handleHostAuthMessage(session, channel, message).catch((authError) => {
                core.showErrorPopup(authError instanceof Error ? authError.message : String(authError));
            });
            return;
        }
        if (message === liveResyncRequestMessage) {
            void syncLiveHostPeer(session).catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
            return;
        }
        if (message.startsWith(liveAckPrefix)) {
            const sequence = Number(message.slice(liveAckPrefix.length));
            if (Number.isSafeInteger(sequence) && sequence > 0
                && sequence <= (hostSendSequences.get(session) || 0)) {
                hostAcknowledgedSequences.set(
                    session,
                    Math.max(hostAcknowledgedSequences.get(session) || 0, sequence),
                );
            }
            return;
        }
        if (message.startsWith(liveDeviceNamePrefix)) {
            const deviceName = message.slice(liveDeviceNamePrefix.length).trim();
            const deviceId = hostPeerDeviceIds.get(session);
            if (!deviceId || !deviceName || deviceName.length > 40) {
                core.showErrorPopup("The connected device sent an invalid device name.");
                return;
            }
            const previousName = persistedHostPeers.get(deviceId)?.deviceName;
            rememberHostPeer(deviceId, deviceName);
            hostPeerNamesAnnounced.add(session);
            sendHostDeviceName(session, channel);
            renderLiveHostPeers();
            if (previousName !== deviceName) {
                showLiveSyncNotice(
                    previousName
                        ? `${describeLivePeer("Client", deviceId, deviceName)} updated its name.`
                        : `${describeLivePeer("Client", deviceId, deviceName)} connected to live sync.`,
                    "info",
                    "person",
                );
            }
            return;
        }
        if (message.startsWith(liveSyncStatePrefix)) {
            try {
                const remoteState = parseLivePeerSyncState(message);
                const previousDeviceId = hostPeerDeviceIds.get(session);
                if (previousDeviceId && previousDeviceId !== remoteState.deviceId) {
                    hostPeerAuthenticatedEvents.delete(session);
                    hostAuthChallenges.delete(session);
                    hostForcedPermissiveAcknowledged.delete(session);
                    hostPeerNamesAnnounced.delete(session);
                }
                hostPeerSyncStates.set(session, remoteState);
                hostPeerDeviceIds.set(session, remoteState.deviceId);
                const persistedPeer = rememberHostPeer(remoteState.deviceId);
                if (remoteState.eventId) {
                    void countDeferredLiveSyncSnapshots("inbox", remoteState.eventId)
                        .then((pendingCount) => broadcastDeferredQueueStatus(remoteState.eventId || "", pendingCount))
                        .catch((syncError) => {
                            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                        });
                }
                hostPeerForcedPermissive.set(session, persistedPeer.forcedPermissive);
                if (persistedPeer.forcedPermissive
                    && remoteState.eventId === core.state.eventId
                    && remoteState.accessLevel === "permissive") {
                    hostForcedPermissiveAcknowledged.add(session);
                }
                const canReauthWithoutProof = persistedPeer.forcedPermissive
                    && hostForcedPermissiveAcknowledged.has(session)
                    && remoteState.eventId === core.state.eventId
                    && remoteState.accessLevel === "confidential"
                    && !remoteState.proofRequired
                    && !core.state.liveSyncProofRequired
                    && core.state.accessLevel === "confidential";
                if (canReauthWithoutProof) {
                    persistedPeer.forcedPermissive = false;
                    persistedHostPeers.set(remoteState.deviceId, persistedPeer);
                    hostPeerForcedPermissive.set(session, false);
                    hostForcedPermissiveAcknowledged.delete(session);
                    persistLiveSession();
                } else if (persistedPeer.forcedPermissive
                    && !hostForcedPermissiveAcknowledged.has(session)
                    && channel.readyState === "open") {
                    channel.send(liveForcePermissiveMessage);
                }
                renderLiveHostPeers();
                void syncLiveHostPeer(session).catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
            } catch (syncError) {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            }
            return;
        }
        if (message === liveHeartbeatMessage || message === livePongMessage || message === legacyLivePingMessage) {
            recordHostKeepAlive(session);
            return;
        }
        if (message.startsWith(liveKeepAlivePrefix)) return;
        if (message.startsWith(liveDeferredSnapshotPrefix)) {
            void handleDeferredSnapshotMessage(
                session,
                channel,
                message.slice(liveDeferredSnapshotPrefix.length),
            ).catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
            return;
        }
        if (!message.startsWith(liveSnapshotPrefix)) return;
        const remoteState = hostPeerSyncStates.get(session);
        queueLiveSnapshot(
            message.slice(liveSnapshotPrefix.length),
            remoteState,
            () => hostChannels.get(session) === channel
                && hostPeerSyncStates.get(session) === remoteState,
            session,
            channel,
        );
    });
}

async function createLiveHostOffer(): Promise<void> {
    if (pendingHostOfferSession) {
        const previousSession = pendingHostOfferSession;
        pendingHostOfferSession = null;
        const previousChannel = hostChannels.get(previousSession);
        const previousPeer = hostPeers.get(previousSession);
        hostChannels.delete(previousSession);
        hostPeers.delete(previousSession);
        hostPeerSyncStates.delete(previousSession);
        hostPeerStateAnnouncements.delete(previousSession);
        hostPeerNamesAnnounced.delete(previousSession);
        clearHostKeepAliveState(previousSession);
        previousChannel?.close();
        previousPeer?.close();
    }
    liveRole = LiveSyncRole.HOST;
    lastBroadcastLiveDeviceCount = null;
    lastResponsiveHostSessions.clear();
    liveClientHostDeviceId = null;
    persistLiveSession();
    setLiveSyncIndicator(false, "Live sync disconnected");
    core.liveHostOfferText.value = "";
    core.liveHostAnswerText.value = "";
    core.liveClientOfferText.value = "";
    core.liveClientAnswerText.value = "";
    core.hostWebRTCButton.disabled = true;
    core.joinWebRTCButton.disabled = true;
    core.disconnectWebRTCButton.disabled = false;
    updateLivePairingPresentation();
    core.regenerateLiveQrButton.hidden = false;
    core.regenerateLiveQrButton.setAttribute(
        "aria-label",
        livePairingMethod === "qr" ? "Generate new QR code" : "Generate a new offer",
    );
    core.regenerateLiveQrButton.title = livePairingMethod === "qr" ? "Generate new QR code" : "Generate a new offer";
    const peer = new RTCPeerConnection();
    getLivePeerRole(peer);
    const session = crypto.randomUUID();
    pendingHostOfferSession = session;
    const channel = peer.createDataChannel("attendance");
    configureHostChannel(session, channel);
    hostPeers.set(session, peer);
    peer.addEventListener("connectionstatechange", () => {
        if (peer.connectionState === "failed" || peer.connectionState === "closed") {
            hostPeers.delete(session);
            hostPeerSyncStates.delete(session);
            hostPeerStateAnnouncements.delete(session);
            if (pendingHostOfferSession === session) pendingHostOfferSession = null;
            clearHostKeepAliveState(session);
            if (channel.readyState === "open" || channel.readyState === "connecting") channel.close();
            if (!getOpenHostChannelCount()) stopLiveKeepAlive();
        }
    });
    try {
        await peer.setLocalDescription(await peer.createOffer());
        await waitForIceGathering(peer);
        if (!peer.localDescription?.sdp) throw new Error("Live sync could not create an offer.");
        const offerSignal = encodeLiveSignalPayload("offer", peer.localDescription.sdp);
        core.liveHostOfferText.value = offerSignal;
        updateLivePairingPresentation();
        const connectedDevices = getOpenHostChannelCount();
        core.liveSyncMessage.textContent = connectedDevices
            ? `${connectedDevices} device${connectedDevices === 1 ? "" : "s"} connected. ${
                livePairingMethod === "qr" ? "Let another device scan this offer." : "Share this offer with another device."
            }`
            : livePairingMethod === "qr"
                ? "Let a device scan this live-sync offer."
                : "Copy this offer to the guest device.";
        setLiveSyncStatus(
            connectedDevices
                ? `Live host: ${connectedDevices} device${connectedDevices === 1 ? "" : "s"} connected`
                : "Live host offer ready",
            connectedDevices > 0,
        );
        await applyLivePairingMethod();
    } catch (offerError) {
        if (pendingHostOfferSession === session) pendingHostOfferSession = null;
        hostChannels.delete(session);
        hostPeers.delete(session);
        hostPeerSyncStates.delete(session);
        hostPeerStateAnnouncements.delete(session);
        channel.close();
        peer.close();
        throw offerError;
    }
}

async function joinLiveHostOffer(payload: LiveSignalDescription): Promise<void> {
    if (payload.type !== "offer") throw new Error("Paste or scan a host offer.");
    clientHostSyncState = null;
    liveClientHostDeviceName = null;
    clientHostIdentityAnnounced = false;
    clientSyncStateAnnouncement = "";
    clientDeviceNameSent = false;
    clientAuthenticatedEvent = null;
    clientAuthChallenge = null;
    clientSendSequence = 0;
    clientReceiveSequence = 0;
    clientAcknowledgedSequence = 0;
    deferredClientHostCounts.clear();
    liveRole = LiveSyncRole.CLIENT;
    liveClientHostDeviceId = null;
    liveClientDeviceCount = 0;
    persistLiveSession();
    core.liveClientOfferText.value = "";
    core.liveClientAnswerText.value = "";
    core.hostWebRTCButton.disabled = true;
    core.joinWebRTCButton.disabled = true;
    core.disconnectWebRTCButton.disabled = false;
    updateLivePairingPresentation();
    core.regenerateLiveQrButton.hidden = true;
    const previousChannel = clientChannel;
    clientChannel = null;
    previousChannel?.close();
    const previousPeer = clientPeer;
    clientPeer = null;
    previousPeer?.close();
    const peer = new RTCPeerConnection();
    clientPeer = peer;
    getLivePeerRole(peer);
    peer.addEventListener("datachannel", (event) => {
        const channel = event.channel;
        let channelWasConnected = false;
        clientDeviceNameSent = false;
        clientChannel = channel;
        channel.addEventListener("open", () => {
            if (clientChannel !== channel) return;
            channelWasConnected = true;
            setLiveSyncStatus("Connected to live host", true);
            liveClientDeviceCount = 2;
            setLiveSyncIndicator(true, "2 devices connected", liveClientDeviceCount);
            channel.send(liveHeartbeatMessage);
            liveInitialSnapshotPending = true;
            startLiveKeepAlive();
            void broadcastLiveSnapshot().catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
        });
        channel.addEventListener("close", () => {
            if (clientChannel !== channel) return;
            const disconnectedHostId = clientHostSyncState?.deviceId || liveClientHostDeviceId;
            const disconnectedHostName = liveClientHostDeviceName;
            clientChannel = null;
            clientHostSyncState = null;
            liveClientHostDeviceName = null;
            clientHostIdentityAnnounced = false;
            clientSyncStateAnnouncement = "";
            clientAuthenticatedEvent = null;
            clientAuthChallenge = null;
            clientSendSequence = 0;
            clientReceiveSequence = 0;
            clientAcknowledgedSequence = 0;
            liveInitialSnapshotPending = false;
            liveClientDeviceCount = 0;
            setLiveSyncStatus("Live sync disconnected");
            setLiveSyncIndicator(false, "Live sync inactive");
            stopLiveKeepAlive();
            if (channelWasConnected && !intentionallyClosedLiveChannels.has(channel)) {
                showLiveSyncNotice(
                    `Disconnected from ${describeLivePeer("Host", disconnectedHostId, disconnectedHostName)}.`,
                    "warning",
                    "link_off",
                );
            }
        });
        channel.addEventListener("message", (messageEvent) => {
            if (clientChannel !== channel) return;
            const message = String(messageEvent.data);
            if (message.startsWith(liveAuthChallengePrefix) || message.startsWith(liveAuthResponsePrefix)) {
                void handleClientAuthMessage(channel, message).catch((authError) => {
                    core.showErrorPopup(authError instanceof Error ? authError.message : String(authError));
                });
                return;
            }
            if (message === liveResyncRequestMessage) {
                void syncLiveClientPeer().catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
                return;
            }
            if (message.startsWith(liveAckPrefix)) {
                const sequence = Number(message.slice(liveAckPrefix.length));
                if (Number.isSafeInteger(sequence) && sequence > 0 && sequence <= clientSendSequence) {
                    clientAcknowledgedSequence = Math.max(clientAcknowledgedSequence, sequence);
                    sendClientDeviceName(channel);
                }
                return;
            }
            if (message === liveForcePermissiveMessage) {
                clientAuthenticatedEvent = null;
                clientAuthChallenge = null;
                const shouldNotify = app.applyRemotePermissiveDowngrade();
                persistLiveSession();
                setLiveSyncStatus("Host moved this device to permissive sync");
                if (shouldNotify) {
                    showLiveSyncNotice(
                        `${describeLivePeer("Host", liveClientHostDeviceId, liveClientHostDeviceName)} moved this device to permissive sync. Re-enter confidential access to restore full sync.`,
                        "warning",
                        "lock",
                    );
                }
                return;
            }
            if (message === liveProbeMessage || message === legacyLivePingMessage) {
                if (channel.readyState === "open") channel.send(livePongMessage);
                return;
            }
            if (message.startsWith(liveKeepAlivePrefix)) return;
            if (message.startsWith(liveDeferredAckPrefix)) {
                void handleDeferredSnapshotAck(message.slice(liveDeferredAckPrefix.length)).catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
                return;
            }
            if (message.startsWith(liveDeferredStatusPrefix)) {
                void handleDeferredQueueStatus(message.slice(liveDeferredStatusPrefix.length)).catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
                return;
            }
            if (message.startsWith(liveDeviceNamePrefix)) {
                const deviceName = message.slice(liveDeviceNamePrefix.length).trim();
                if (!deviceName || deviceName.length > 40) {
                    core.showErrorPopup("The live-sync host sent an invalid device name.");
                    return;
                }
                liveClientHostDeviceName = deviceName;
                const hostDeviceId = clientHostSyncState?.deviceId || liveClientHostDeviceId;
                if (hostDeviceId) {
                    const hostDescription = describeLivePeer("Host", hostDeviceId, deviceName);
                    setLiveSyncStatus(`Connected to ${hostDescription}`, true);
                    setLiveSyncIndicator(
                        true,
                        `${liveClientDeviceCount} device${liveClientDeviceCount === 1 ? "" : "s"} connected`,
                        liveClientDeviceCount,
                    );
                    if (!clientHostIdentityAnnounced) {
                        clientHostIdentityAnnounced = true;
                        showLiveSyncNotice(`Connected to ${hostDescription}.`, "info", "lan");
                    }
                }
                return;
            }
            if (message.startsWith(liveSyncStatePrefix)) {
                try {
                    const remoteState = parseLivePeerSyncState(message);
                    const changedHost = clientHostSyncState?.deviceId !== remoteState.deviceId
                        || clientHostSyncState?.sessionId !== remoteState.sessionId
                        || clientHostSyncState?.eventId !== remoteState.eventId;
                    clientHostSyncState = remoteState;
                    liveClientHostDeviceId = remoteState.deviceId;
                    if (changedHost) {
                        liveClientHostDeviceName = null;
                        clientHostIdentityAnnounced = false;
                        clientAuthenticatedEvent = null;
                        clientAuthChallenge = null;
                    }
                    persistLiveSession();
                    const syncTask = changedHost
                        ? resendDeferredSnapshots(channel).then(() => syncLiveClientPeer())
                        : syncLiveClientPeer();
                    void syncTask.catch((syncError) => {
                        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                    });
                } catch (syncError) {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                }
                return;
            }
            if (message.startsWith(liveDeviceCountPrefix)) {
                const count = Number.parseInt(message.slice(liveDeviceCountPrefix.length), 10);
                if (Number.isSafeInteger(count) && count >= 1) {
                    liveClientDeviceCount = count;
                    setLiveSyncIndicator(
                        true,
                        `${count} device${count === 1 ? "" : "s"} connected`,
                        count,
                    );
                }
                return;
            }
            if (!message.startsWith(liveSnapshotPrefix)) return;
            const remoteState = clientHostSyncState;
            queueLiveSnapshot(
                message.slice(liveSnapshotPrefix.length),
                remoteState || undefined,
                () => clientChannel === channel && clientHostSyncState === remoteState,
                undefined,
                channel,
            );
        });
    });
    try {
        await peer.setRemoteDescription({ type: payload.type, sdp: payload.sdp });
        if (clientPeer !== peer) return;
        await peer.setLocalDescription(await peer.createAnswer());
        await waitForIceGathering(peer);
        if (clientPeer !== peer) return;
        if (!peer.localDescription?.sdp) throw new Error("Live sync could not create an answer.");
        const answerSignal = encodeLiveSignalPayload("answer", peer.localDescription.sdp);
        core.liveClientAnswerText.value = answerSignal;
        updateLivePairingPresentation();
        core.liveSyncMessage.textContent = livePairingMethod === "qr"
            ? "Live-sync answer ready. Let the host scan this QR code."
            : "Live-sync answer ready. Copy it back to the host.";
        showLiveSyncNotice(livePairingMethod === "qr"
            ? "Host offer scanned successfully. Show this answer QR to the host."
            : "Host offer accepted. Copy this answer to the host.");
        await applyLivePairingMethod();
    } catch (joinError) {
        if (clientPeer === peer) {
            clientPeer = null;
            const failedChannel = getCurrentClientChannel();
            clientChannel = null;
            failedChannel?.close();
            peer.close();
            core.liveClientAnswerText.value = "";
            core.liveSyncMessage.textContent = "The offer could not be applied. Scan or paste a fresh host offer.";
            persistLiveSession();
            updateLivePairingPresentation();
        }
        throw joinError;
    }
}

async function acceptLiveHostAnswer(payload: LiveSignalDescription): Promise<void> {
    if (liveRole !== LiveSyncRole.HOST) throw new Error("This device is not hosting live sync.");
    if (payload.type !== "answer") throw new Error("Paste or scan a guest answer.");
    const session = pendingHostOfferSession;
    if (!session) throw new Error("Create an offer before applying its answer.");
    const peer = hostPeers.get(session);
    if (!peer) throw new Error("The current WebRTC offer is no longer active. Generate a new offer.");
    await peer.setRemoteDescription({ type: payload.type, sdp: payload.sdp });
    pendingHostOfferSession = null;
    core.liveSyncMessage.textContent = "Connecting live-sync device...";
    showLiveSyncNotice("Answer received. Connecting to the live device...");
}

async function handleLiveQr(raw: string): Promise<boolean> {
    let payload: LiveSignalDescription;
    try {
        payload = decodeLiveSignalPayload(raw);
    } catch {
        return false;
    }
    return applyLiveSignal(payload);
}

async function handleLiveQrBytes(raw: Uint8Array): Promise<boolean> {
    let payload: LiveSignalDescription;
    try {
        payload = decodeLiveSignalBytes(raw);
    } catch {
        return false;
    }
    return applyLiveSignal(payload);
}

async function applyLiveSignal(payload: LiveSignalDescription): Promise<boolean> {
    if (payload.type === "offer") await joinLiveHostOffer(payload);
    else await acceptLiveHostAnswer(payload);
    return true;
}

async function handleManualLiveSignal(raw: string, expectedRole: LiveSyncRole): Promise<void> {
    const payload = decodeLiveSignalPayload(raw.trim());
    if (expectedRole === LiveSyncRole.CLIENT && payload.type === "offer") {
        await joinLiveHostOffer(payload);
        return;
    }
    if (expectedRole === LiveSyncRole.HOST && payload.type === "answer") {
        await acceptLiveHostAnswer(payload);
        return;
    }
    throw new Error(expectedRole === LiveSyncRole.CLIENT
        ? "Paste the host's WebRTC offer."
        : "Paste the guest's WebRTC answer.");
}

async function copyLiveSignal(textArea: HTMLTextAreaElement, signalName: string): Promise<void> {
    if (!navigator.clipboard?.writeText) {
        textArea.focus();
        textArea.select();
        core.showErrorPopup(`Clipboard access is unavailable. The ${signalName} is selected; copy it manually.`);
        return;
    }
    try {
        await navigator.clipboard.writeText(textArea.value);
        core.liveSyncMessage.textContent = `${signalName} copied. Paste it on the other device.`;
    } catch (copyError) {
        textArea.focus();
        textArea.select();
        core.showErrorPopup(
            `Could not copy the ${signalName}. The text is selected so you can copy it manually. ${
                copyError instanceof Error ? copyError.message : String(copyError)
            }`,
        );
    }
}

async function applyLiveSnapshot(
    raw: string,
    showChanges: boolean = true,
    initialGuest: boolean = false,
    isCurrent: () => boolean = () => true,
): Promise<void> {
    requireConfidentialAccess();
    const payload = JSON.parse(raw) as core.ParsedSyncPayload;
    if (
        payload.v !== 6
        || payload.m !== "confidential"
        || payload.e !== core.state.eventId
        || typeof payload.h !== "string"
        || typeof payload.s !== "string"
        || (payload.i !== undefined && typeof payload.i !== "string")
        || !isRemovedStudentIndices(payload.r)
        || !isSyncDevice(payload.d)
        || !isSyncNotes(payload.n)
    ) {
        throw new Error("This live sync snapshot is not valid for the selected event.");
    }
    const sourceDevice = payload.d;
    const incomingRevisions = getSnapshotRevisions(payload);
    syncLiveRevisionState();
    if (payload.h !== await core.getDatasetHash()) {
        throw new Error("The live sync data.csv fingerprint does not match this device.");
    }
    if (!isCurrent()) return;
    core.mergeEventNotes(payload.n, "live-sync", sourceDevice);
    applyRevisionAwareRemovedStudents(payload.r, incomingRevisions.removedStudents, sourceDevice);
    applyRevisionAwareInspectionStatuses(
        payload.i,
        incomingRevisions.inspection,
        initialGuest,
        sourceDevice,
    );

    const statuses = decodePackedStatuses(payload.s);
    const overridden: string[] = [];
    const incomingStatuses = new Map<number, core.AttendanceStatus>();
    core.state.records.forEach((_, index) => incomingStatuses.set(index, core.AttendanceStatus.UNPROCESSED));
    statuses.forEach((entry) => {
        if (Array.isArray(entry) && typeof entry[0] === "number" && core.isAttendanceStatus(entry[1])) {
            incomingStatuses.set(entry[0], entry[1]);
        }
    });

    core.state.records.forEach((record, index) => {
        const incoming = incomingStatuses.get(index) || core.AttendanceStatus.UNPROCESSED;
        const local = core.getAttendanceStatus(record);
        const incomingRevision = incomingRevisions.attendance[index];
        if (!incomingRevision) throw new Error("This live sync contains invalid attendance revisions.");
        if (compareLiveSyncRevisions(incomingRevision, liveAttendanceRevisions[index]) <= 0) return;
        if (initialGuest && local !== incoming) {
            overridden.push(`${record.name}: ${local} -> ${incoming}`);
            return;
        }
        if (local !== incoming) {
            overridden.push(`${record.name}: ${local} -> ${incoming}`);
        }
        liveAttendanceRevisions[index] = incomingRevision;
        liveRevisionCounter = Math.max(liveRevisionCounter, incomingRevision.counter);
        core.setAttendanceStatus(record, incoming, "live-sync", sourceDevice);
    });

    setObservedLiveStatusValues();
    persistLiveRevisions();
    core.saveAttendance();
    core.renderPreservingScrollCallback();
    await refreshSyncQr();

    if (!showChanges) return;

    if (initialGuest && overridden.length > 0) {
        guestAwaitingConflictResolution = true;
        core.liveConflictPendingMessage.textContent =
            `${overridden.length} conflicting status${overridden.length === 1 ? "" : "es"} are waiting for the host to resolve.`;
        if (!core.liveConflictPendingDialog.open) core.liveConflictPendingDialog.showModal();
        return;
    }

    if (!initialGuest && guestAwaitingConflictResolution) {
        guestAwaitingConflictResolution = false;
        if (core.liveConflictPendingDialog.open) core.liveConflictPendingDialog.close();
    }

    if (overridden.length > 0) {
        showSyncToast(`${overridden.length} status${overridden.length === 1 ? "" : "es"} overridden`, true);
    }
}

async function applySyncPayload(
    raw: string,
    liveInitial: boolean = false,
    live: boolean = false,
    isCurrent: () => boolean = () => true,
): Promise<void> {
    if (await handleLiveQr(raw)) return;
    if (raw.startsWith(liveSnapshotPrefix)) {
        requireConfidentialAccess();
        await receiveLiveSnapshot(raw.slice(liveSnapshotPrefix.length));
        return;
    }
    const payload = JSON.parse(raw) as core.ParsedSyncPayload;
    if (
        payload.v !== 6
        || (payload.m !== "confidential" && payload.m !== "permissive")
        || payload.e !== core.state.eventId
        || typeof payload.h !== "string"
        || typeof payload.s !== "string"
        || (payload.i !== undefined && typeof payload.i !== "string")
        || !isRemovedStudentIndices(payload.r)
        || !isSyncDevice(payload.d)
        || !isSyncNotes(payload.n)
    ) {
        throw new Error("This QR code is not valid for the selected event.");
    }
    if (!core.state.accessLevel) throw new Error("Enter an event password before syncing.");
    if (core.state.accessLevel === "permissive" && payload.m !== "permissive") {
        throw new Error("Permissive access can only receive inspection and team-note syncs.");
    }
    if (payload.m === "permissive" && (payload.s !== "" || payload.r.length > 0 || payload.n.students.length > 0)) {
        throw new Error("This permissive sync contains restricted attendance or student data.");
    }
    const expectedHash = payload.m === "permissive"
        ? await core.getInspectionDatasetHash()
        : await core.getDatasetHash();
    if (!isCurrent()) return;
    if (payload.h !== expectedHash) {
        throw new Error(payload.m === "permissive"
            ? "The inspection data fingerprint does not match this device."
            : "The data.csv fingerprint does not match this device.");
    }
    if (payload.m === "permissive") {
        const source = live ? "live-sync" : "qr-sync";
        if (live) {
            const incomingRevisions = getSnapshotRevisions(payload);
            syncLiveRevisionState();
            applyRevisionAwareInspectionStatuses(
                payload.i,
                incomingRevisions.inspection,
                liveInitial,
                payload.d,
            );
            setObservedLiveStatusValues();
            persistLiveRevisions();
        } else {
            applyInspectionStatuses(payload.i, source, payload.d, liveInitial);
        }
        core.mergeEventNotes(payload.n, source, payload.d);
        core.renderPreservingScrollCallback();
        await refreshSyncQr();
        core.syncMessage.textContent = payload.i === undefined
            ? "Team notes synced. Share or scan the updated QR code."
            : "Inspection statuses and team notes synced. Share or scan the updated QR code.";
        return;
    }
    requireConfidentialAccess();
    const sourceDevice = payload.d;
    const source = live ? "live-sync" : "qr-sync";
    core.mergeEventNotes(payload.n, source, sourceDevice);
    core.mergeRemovedStudentIndices(payload.r, source, sourceDevice);
    applyInspectionStatuses(
        payload.i,
        source,
        sourceDevice,
        liveInitial,
    );
    discrepancies.clear();
    pendingSyncChoices.clear();
    const importedCounts = new Map<core.AttendanceStatus, number>(core.attendanceStatuses.map((status) => [status, 0]));
    const statuses = decodePackedStatuses(payload.s);
    statuses.forEach((entry) => {
        if (!Array.isArray(entry) || typeof entry[0] !== "number" || !core.isAttendanceStatus(entry[1]) || !core.state.records[entry[0]]) return;
        const record = core.state.records[entry[0]];
        const incoming = entry[1];
        const local = core.getAttendanceStatus(record);
        if (local !== core.AttendanceStatus.UNPROCESSED && local !== incoming) {
            discrepancies.set(core.attendanceKey(record), { name: record.name, local, incoming });
            pendingSyncChoices.set(core.attendanceKey(record), { record, incoming, sourceDevice });
            return;
        }
        core.setAttendanceStatus(record, incoming, source, sourceDevice);
        importedCounts.set(incoming, (importedCounts.get(incoming) || 0) + 1);
    });
    core.saveAttendance();
    core.renderPreservingScrollCallback();
    const importedCount = [...importedCounts.values()].reduce((total, count) => total + count, 0);
    await refreshSyncQr();
    core.syncMessage.textContent = discrepancies.size ? "Review the flagged differences before applying them." : "Ready to scan or share the updated QR code.";
    core.syncStatusTally.replaceChildren(...[
        [core.AttendanceStatus.PRESENT, "Present", "check"],
        [core.AttendanceStatus.ABSENT, "Absent", "close"],
        [core.AttendanceStatus.FLAGGED, "Flagged", "flag"],
    ].map(([status, label, icon]) => {
        const item = core.syncStatusTallyTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
        item.classList.add(status as string);
        const tallyIcon = core.child<HTMLElement>(item, ".sync-tally-icon");
        tallyIcon.textContent = icon as string;
        tallyIcon.title = label as string;
        core.child<HTMLElement>(item, ".sync-tally-count").textContent = String(importedCounts.get(status as core.AttendanceStatus) || 0);
        core.child<HTMLElement>(item, ".sync-tally-label").textContent = label as string;
        return item;
    }));
    const statusIcons: Record<core.AttendanceStatus, string> = {
        [core.AttendanceStatus.UNPROCESSED]: "question_mark",
        [core.AttendanceStatus.PRESENT]: "check",
        [core.AttendanceStatus.ABSENT]: "close",
        [core.AttendanceStatus.FLAGGED]: "flag",
    };
    const table = core.syncReviewTableTemplate.content.firstElementChild!.cloneNode(true) as HTMLTableElement;
    const body = core.child<HTMLTableSectionElement>(table, "tbody");
    [...pendingSyncChoices].forEach(([key, choice]) => {
        const row = core.syncReviewRowTemplate.content.firstElementChild!.cloneNode(true) as HTMLTableRowElement;
        const local = core.getAttendanceStatus(choice.record);
        core.child<HTMLElement>(row, ".sync-review-team-number").textContent = choice.record.teamCode;
        core.child<HTMLElement>(row, ".sync-review-division").textContent = `${choice.record.division} · ${choice.record.organisation}`;
        core.child<HTMLElement>(row, ".sync-review-person").textContent = choice.record.name;
        const choiceButtons = row.querySelectorAll<HTMLButtonElement>(".sync-choice-button");
        const options: Array<[string, core.AttendanceStatus, string]> = [
            ["local", local, "This device"],
            ["incoming", choice.incoming, "Scanned device"],
        ];
        options.forEach(([source, status, label], index) => {
            const button = choiceButtons[index];
            button.dataset.syncChoice = key;
            button.dataset.syncSource = source;
            button.dataset.syncStatus = status;
            button.setAttribute("aria-pressed", source === "local" ? "true" : "false");
            button.setAttribute("aria-label", `${label}: ${status}`);
            const icon = document.createElement("span");
            icon.className = `material-symbols-outlined sync-status-icon ${status}`;
            icon.setAttribute("aria-hidden", "true");
            icon.title = status;
            icon.textContent = statusIcons[status];
            const statusLabel = document.createElement("span");
            statusLabel.className = "sync-status-label";
            statusLabel.textContent = status;
            button.replaceChildren(icon, statusLabel);
        });
        body.append(row);
    });
    core.syncReviewList.replaceChildren(table);
    core.syncConflictHeading.hidden = false;
    const hasConflicts = pendingSyncChoices.size > 0;
    core.syncConflictIcon.textContent = hasConflicts ? "warning" : "check_circle";
    core.syncConflictLabelText.textContent = hasConflicts ? "Conflicts to resolve" : "No conflicts to resolve";
    core.syncConflictHeading.classList.toggle("has-conflicts", hasConflicts);
    core.syncReviewList.hidden = !hasConflicts;
    core.applySyncReviewButton.hidden = !hasConflicts;
    core.syncReviewSummary.textContent = pendingSyncChoices.size
        ? `${importedCount} imported successfully. ${pendingSyncChoices.size} conflicting status${pendingSyncChoices.size === 1 ? "" : "es"} need review.`
        : `${importedCount} status${importedCount === 1 ? "" : "es"} imported successfully.`;
    // The first live pairing snapshot may contain conflicts. Regular QR scans
    // keep the existing summary behavior, while later live snapshots auto-merge.
    if (!liveInitial || pendingSyncChoices.size > 0) {
        if (!core.syncReviewDialog.open) core.syncReviewDialog.showModal();
    }
}

core.hostWebRTCButton.addEventListener("click", () => {
    void createLiveHostOffer().catch((liveError) => {
        setLiveSyncStatus("Live sync could not start");
        core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
    });
});
core.joinWebRTCButton.addEventListener("click", () => {
    liveRole = LiveSyncRole.CLIENT;
    persistLiveSession();
    core.hostWebRTCButton.disabled = true;
    core.joinWebRTCButton.disabled = true;
    core.disconnectWebRTCButton.disabled = false;
    core.regenerateLiveQrButton.hidden = true;
    updateLivePairingPresentation();
    if (livePairingMethod === "manual") {
        setLiveSyncStatus("Paste the host's WebRTC offer");
        core.liveSyncMessage.textContent = "Paste the host's offer below.";
        return;
    }
    setLiveSyncStatus("Scan a host live-sync QR code");
    core.liveSyncMessage.textContent = "Scanning for a host live-sync offer.";
    void applyLivePairingMethod().catch((liveError) => {
        resetFailedLiveJoin();
        core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
    });
});
core.livePairingMethodInputs.forEach((input) => {
    input.addEventListener("change", () => {
        if (!input.checked) return;
        livePairingMethod = input.value === "manual" ? "manual" : "qr";
        void applyLivePairingMethod().catch((syncError) => {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        });
    });
});
core.liveClientOfferForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void handleManualLiveSignal(core.liveClientOfferText.value, LiveSyncRole.CLIENT).catch((syncError) => {
        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
    });
});
core.liveHostAnswerForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void handleManualLiveSignal(core.liveHostAnswerText.value, LiveSyncRole.HOST).then(() => {
        core.liveHostAnswerText.value = "";
    }).catch((syncError) => {
        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
    });
});
core.copyLiveHostOfferButton.addEventListener("click", () => {
    void copyLiveSignal(core.liveHostOfferText, "offer");
});
core.generateLiveManualOfferButton.addEventListener("click", () => {
    void createLiveHostOffer().catch((liveError) => {
        core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
    });
});
core.copyLiveClientAnswerButton.addEventListener("click", () => {
    void copyLiveSignal(core.liveClientAnswerText, "answer");
});
core.deviceNameInput.addEventListener("change", () => {
    if (!core.setDeviceName(core.deviceNameInput.value)) return;
    const channel = clientChannel;
    if (liveRole === LiveSyncRole.CLIENT) {
        if (clientDeviceNameSent && channel?.readyState === "open") {
            sendClientDeviceName(channel, true);
        }
        return;
    }
    if (liveRole === LiveSyncRole.HOST) {
        hostPeerNamesAnnounced.forEach((session) => {
            const hostChannel = hostChannels.get(session);
            if (hostChannel) sendHostDeviceName(session, hostChannel);
        });
    }
});
core.disconnectWebRTCButton.addEventListener("click", disconnectLiveSync);
core.liveSyncIndicator.addEventListener("click", () => {
    if (liveRole === LiveSyncRole.HOST) {
        renderLiveHostPeers();
        if (!core.liveHostPeerDialog.open) core.liveHostPeerDialog.showModal();
    } else if (liveRole === LiveSyncRole.CLIENT) {
        const hostDeviceId = clientHostSyncState?.deviceId || liveClientHostDeviceId;
        showLiveSyncNotice(
            hostDeviceId
                ? `Connected to ${describeLivePeer("Host", hostDeviceId, liveClientHostDeviceName)}.`
                : "This device is connected to its live-sync host.",
            "info",
            "lan",
        );
    }
});
core.closeLiveHostPeersButton.addEventListener("click", () => core.liveHostPeerDialog.close());
core.liveHostPeerList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>("button[data-peer-action]");
    const session = button?.dataset.peerSession;
    if (!button || !session) return;
    if (button.dataset.peerAction === "kick") {
        void kickLiveHostPeer(session).catch((kickError) => {
            core.showErrorPopup(kickError instanceof Error ? kickError.message : String(kickError));
        });
    } else if (button.dataset.peerAction === "downgrade") {
        try {
            downgradeLiveHostPeer(session);
        } catch (downgradeError) {
            core.showErrorPopup(downgradeError instanceof Error ? downgradeError.message : String(downgradeError));
        }
    }
});
core.liveHostPeerDialog.addEventListener("cancel", () => core.liveHostPeerDialog.close());
core.regenerateLiveQrButton.addEventListener("click", () => {
    void createLiveHostOffer().catch((liveError) => {
        core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
    });
});
core.syncAttendanceButton.addEventListener("click", () => {
    core.syncMethodDialog.showModal();
});

async function openQrSync(): Promise<void> {
    core.syncMethodDialog.close();
    core.syncMessage.textContent = "Preparing sync QR code and camera...";
    core.syncCanvas.hidden = false;
    core.syncVideo.hidden = false;
    core.syncDialog.showModal();
    void lockSyncOrientation();
    await refreshSyncQr();
    await startSyncCamera();
    core.syncMessage.textContent = "Show this QR code to another device or scan its QR code.";
    const BarcodeDetectorConstructor = window.BarcodeDetector;
    const detector = BarcodeDetectorConstructor
        ? new BarcodeDetectorConstructor({ formats: ["qr_code"] })
        : null;
    const scan = async (): Promise<void> => {
        if (!scanLoopActive || !syncStream || core.syncVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        let rawValue: string | undefined;
        try {
            rawValue = await detectQrCode(
                core.syncVideo,
                detector,
                core.syncScanCanvas,
                core.syncScanContext,
            );
        } catch (scanError) {
            stopAfterScanError(core.syncVideo, scanError);
            return;
        }
        if (rawValue) {
            const now = Date.now();
            if (rawValue !== lastScannedPayload || now - lastScannedAt > 1500) {
                lastScannedPayload = rawValue;
                lastScannedAt = now;
                try {
                    await applySyncPayload(rawValue);
                } catch (syncError) {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                }
            }
        }
        requestAnimationFrame(() => { void scan(); });
    };
    void scan();
}

async function openLiveSync(): Promise<void> {
    core.syncMethodDialog.close();
    core.liveSyncDialog.showModal();
    void refreshDeferredSyncStatus().catch((syncError) => {
        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
    });
    void lockSyncOrientation();
    if (liveRole === null) {
        core.liveSyncCanvas.hidden = true;
        core.liveSyncVideo.hidden = true;
        core.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
    } else {
        const isHost = liveRole === LiveSyncRole.HOST;
        core.hostWebRTCButton.disabled = true;
        core.joinWebRTCButton.disabled = true;
        core.disconnectWebRTCButton.disabled = false;
        core.liveSyncCanvas.hidden = false;
        core.liveSyncVideo.hidden = false;
        core.liveSyncMessage.textContent = !isHost && !clientPeer
            ? "Scan the host's fresh offer to reconnect this device."
            : core.liveSyncStatus.textContent;
        core.regenerateLiveQrButton.hidden = !isHost;
        core.regenerateLiveQrButton.setAttribute(
            "aria-label",
            livePairingMethod === "qr" ? "Generate new QR code" : "Generate a new offer",
        );
        core.regenerateLiveQrButton.title = livePairingMethod === "qr" ? "Generate new QR code" : "Generate a new offer";
    }
    updateLivePairingPresentation();
    if (liveRole === LiveSyncRole.HOST) {
        broadcastLiveDeviceCount(true);
    }
    liveScanRunner = null;
    const scan = async (): Promise<void> => {
        if (!liveScanLoopActive || !syncStream || core.liveSyncVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        let detected: { data: string; bytes: Uint8Array } | undefined;
        try {
            detected = detectLiveQrCode(
                core.liveSyncVideo,
                core.liveSyncScanCanvas,
                core.liveSyncScanContext,
            );
        } catch (scanError) {
            stopAfterScanError(core.liveSyncVideo, scanError);
            return;
        }
        if (!liveScanLoopActive || livePairingMethod !== "qr") return;
        if (detected) {
            const now = Date.now();
            const scanKey = detected.bytes.join(",");
            if (scanKey !== lastScannedPayload || now - lastScannedAt > 1500) {
                lastScannedPayload = scanKey;
                lastScannedAt = now;
                try {
                    if (!await handleLiveQrBytes(detected.bytes)) {
                        if (isSupportedSyncPayloadText(detected.data)) {
                            await applySyncPayload(detected.data);
                        }
                    }
                } catch (syncError) {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                }
            }
        }
        requestAnimationFrame(() => { void scan(); });
    };
    liveScanRunner = () => { void scan(); };
    if (liveRole === LiveSyncRole.HOST && hostPeers.size === 0) {
        await createLiveHostOffer();
        return;
    }
    await applyLivePairingMethod();
}

core.chooseQrSyncButton.addEventListener("click", () => {
    void openQrSync().catch((syncError) => {
        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
    });
});
core.chooseLiveSyncButton.addEventListener("click", () => {
    void openLiveSync().catch((syncError) => {
        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
    });
});
core.cameraSelect.addEventListener("change", () => {
    void startSyncCamera(core.cameraSelect.value).catch((scanError) => {
        core.showErrorPopup(scanError instanceof Error ? scanError.message : String(scanError));
    });
});
core.liveCameraSelect.addEventListener("change", () => {
    void startSyncCamera(core.liveCameraSelect.value, core.liveSyncVideo, core.liveCameraSelect, core.liveCameraSelectWrap, true).catch((scanError) => {
        core.showErrorPopup(scanError instanceof Error ? scanError.message : String(scanError));
    });
});
core.closeSyncButton.addEventListener("click", closeSyncDialog);
core.syncDialog.addEventListener("cancel", closeSyncDialog);
core.backQrSyncButton.addEventListener("click", () => backToSyncMethods(true));
core.closeSyncMethodButton.addEventListener("click", () => core.syncMethodDialog.close());
core.syncMethodDialog.addEventListener("cancel", () => core.syncMethodDialog.close());
core.closeLiveSyncButton.addEventListener("click", closeLiveSyncDialog);
core.liveSyncDialog.addEventListener("cancel", closeLiveSyncDialog);
core.backLiveSyncButton.addEventListener("click", () => backToSyncMethods(false));
core.closeLiveSyncSuccessButton.addEventListener("click", () => core.liveSyncSuccessDialog.close());
core.liveSyncSuccessDialog.addEventListener("cancel", () => core.liveSyncSuccessDialog.close());
core.liveConflictPendingDialog.addEventListener("cancel", (event) => event.preventDefault());
core.closeSyncReviewButton.addEventListener("click", () => core.syncReviewDialog.close());
core.closeErrorButton.addEventListener("click", () => {
    if (!core.errorDialogActions.hidden) {
        void app.cancelCurrentEventPassword();
    } else {
        core.errorDialog.close();
    }
});
core.retryErrorButton.addEventListener("click", () => {
    core.errorDialog.close();
    void app.retryCurrentEventPassword();
});
core.cancelErrorButton.addEventListener("click", () => {
    void app.cancelCurrentEventPassword();
});
core.errorDialog.addEventListener("cancel", (event) => {
    if (!core.errorDialogActions.hidden) {
        event.preventDefault();
        void app.cancelCurrentEventPassword();
    } else {
        core.errorDialog.close();
    }
});
core.applySyncReviewButton.addEventListener("click", async () => {
    let appliedCount = 0;
    core.syncReviewList.querySelectorAll<HTMLButtonElement>(".sync-choice-button[aria-pressed='true']").forEach((button) => {
        const choice = pendingSyncChoices.get(button.dataset.syncChoice || "");
        const status = button.dataset.syncStatus;
        if (!choice || !status || !core.isAttendanceStatus(status)) return;
        core.setAttendanceStatus(choice.record, status, "qr-sync", choice.sourceDevice);
        appliedCount += 1;
    });
    core.saveAttendance();
    core.renderPreservingScrollCallback();
    pendingSyncChoices.clear();
    discrepancies.clear();
    core.syncReviewDialog.close();
    core.syncMessage.textContent = `Applied ${appliedCount} reviewed status${appliedCount === 1 ? "" : "es"}.`;
    await refreshSyncQr();
    if (liveRole === LiveSyncRole.HOST) await broadcastLiveSnapshot();
});
const chooseAllSyncSource = (source: "local" | "incoming"): void => {
    core.syncReviewList.querySelectorAll<HTMLButtonElement>(".sync-choice-button").forEach((button) => {
        button.setAttribute("aria-pressed", button.dataset.syncSource === source ? "true" : "false");
    });
};
core.syncReviewList.addEventListener("click", (event) => {
    const target = event.target as Element;
    const bulkButton = target.closest<HTMLButtonElement>(".sync-bulk-button");
    if (bulkButton) {
        chooseAllSyncSource(bulkButton.id === "choose-local-all" ? "local" : "incoming");
        return;
    }
    const button = target.closest<HTMLButtonElement>(".sync-choice-button");
    if (!button) return;
    const key = button.dataset.syncChoice;
    if (!key) return;
    core.syncReviewList.querySelectorAll<HTMLButtonElement>(`.sync-choice-button[data-sync-choice="${CSS.escape(key)}"]`).forEach((option) => {
        option.setAttribute("aria-pressed", option === button ? "true" : "false");
    });
});


core.setBroadcastLiveSnapshotCallback(broadcastLiveSnapshot);
core.setReconcileDeferredLiveSyncCallback(reconcileDeferredLiveSync);
