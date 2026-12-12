import * as QRCode from "qrcode";
import jsQR from "jsqr";
import * as core from "./core";
import * as app from "./app";
import { packInspectionStatuses, unpackInspectionStatuses } from "../lib/inspectionSync";
import { createPermissiveLiveSnapshot } from "../lib/liveSyncPayload";
import { createLiveSyncProof, verifyLiveSyncProof } from "../lib/liveSyncAuth";
import { compareLiveSyncRevisions } from "../lib/liveSyncRevision";

let syncStream: MediaStream | null = null;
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
let liveRole: LiveSyncRole | null = null;
let guestAwaitingConflictResolution = false;
let liveClientHeartbeatTimer: number | null = null;
let liveHostKeepAliveTimer: number | null = null;
const liveKeepAliveIntervalMs = 30_000;
const liveKeepAliveTimeoutMs = 60_000;
const liveKeepAliveCheckIntervalMs = 5_000;
const liveKeepAliveProbeTimeoutMs = 15_000;
type HostKeepAliveState = {
    lastReceivedAt: number;
    probeAttempts: number;
    probeTimer: number | null;
};
type LivePeerSyncState = {
    nextOutboundSequence: number;
    lastSentSequence: number;
    lastReceivedSequence: number;
    initialSnapshotPending: boolean;
};
type LiveStatusState = {
    attendance: core.AttendanceStatus[];
    inspection: core.InspectionStatus[];
    removedStudents: boolean[];
};
type InternalLiveSyncRevisions = {
    attendance: core.LiveSyncRevision[];
    inspection: core.LiveSyncRevision[];
    removedStudents: core.LiveSyncRevision[];
};
let clientPeer: RTCPeerConnection | null = null;
let clientChannel: RTCDataChannel | null = null;
const hostPeers = new Map<string, RTCPeerConnection>();
const hostChannels = new Map<string, RTCDataChannel>();
const hostKeepAliveStates = new Map<string, HostKeepAliveState>();
const hostSyncStates = new Map<string, LivePeerSyncState>();
const hostPeerAccessLevels = new Map<string, core.AccessLevel | null>();
const hostAuthChallenges = new Map<string, string>();
const acceptedHostAnswers = new Set<string>();
let liveClientAccessLevel: core.AccessLevel | null = null;
let liveClientSession: string | null = null;
let clientSyncState: LivePeerSyncState | null = null;
let liveSnapshotReceiveQueue: Promise<void> = Promise.resolve();
let liveRevisionEventId: string | null = null;
let liveRevisionCounter = 0;
let liveAttendanceRevisions: core.LiveSyncRevision[] = [];
let liveInspectionRevisions: core.LiveSyncRevision[] = [];
let liveRemovedStudentRevisions: core.LiveSyncRevision[] = [];
let observedLiveStatusState: LiveStatusState | null = null;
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

function announcePermissiveLiveAccess(): void {
    if (liveRole !== LiveSyncRole.CLIENT
        || core.state.accessLevel !== "permissive"
        || liveClientAccessLevel === "permissive"
        || clientChannel?.readyState !== "open") return;
    requestPermissiveLiveScope();
}

function requestPermissiveLiveScope(force: boolean = false): void {
    if (liveRole !== LiveSyncRole.CLIENT
        || clientChannel?.readyState !== "open"
        || (!force && liveClientAccessLevel === "permissive")) return;
    clientChannel.send(livePermissiveAccessMessage);
    liveClientAccessLevel = "permissive";
}

function stopSyncCamera(): void {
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
    clientSyncState = null;
    core.hostWebRTCButton.disabled = false;
    core.joinWebRTCButton.disabled = false;
    core.disconnectWebRTCButton.disabled = true;
    core.liveRoleInstructions.hidden = true;
    core.liveQrPanel.hidden = true;
    core.liveScannerPanel.hidden = true;
    core.liveSyncCanvas.hidden = true;
    core.liveSyncVideo.hidden = true;
    core.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
    setLiveSyncStatus("Live sync is disconnected");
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
        syncStream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
        });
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
        let devices: MediaDeviceInfo[] = [];
        try {
            devices = (await navigator.mediaDevices.enumerateDevices())
                .filter((device) => device.kind === "videoinput");
        } catch (enumerateError) {
            console.warn("Available cameras could not be listed.", enumerateError);
        }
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

function closeAttendanceSync(): void {
    closeSyncDialog();
    closeLiveSyncDialog();
    disconnectLiveSync();
    if (core.syncMethodDialog.open) core.syncMethodDialog.close();
}

function disconnectLiveSync(): void {
    stopSyncCamera();
    stopLiveKeepAlive();
    hostKeepAliveStates.forEach((state) => {
        if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    });
    hostKeepAliveStates.clear();
    hostSyncStates.clear();
    hostAuthChallenges.clear();
    clientPeer?.close();
    clientPeer = null;
    clientChannel = null;
    hostPeers.forEach((peer) => peer.close());
    hostPeers.clear();
    hostChannels.clear();
    hostPeerAccessLevels.clear();
    acceptedHostAnswers.clear();
    liveClientAccessLevel = null;
    liveClientSession = null;
    liveRole = null;
    clientSyncState = null;
    guestAwaitingConflictResolution = false;
    setLiveSyncIndicator(false, "Live sync inactive");
    setLiveSyncStatus("Live sync is disconnected");
    core.liveSyncCanvas.hidden = true;
    core.liveRoleInstructions.hidden = true;
    core.liveQrPanel.hidden = true;
    core.liveScannerPanel.hidden = true;
    core.liveSyncVideo.hidden = true;
    core.regenerateLiveQrButton.hidden = true;
    core.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
    core.disconnectWebRTCButton.disabled = true;
    core.hostWebRTCButton.disabled = false;
    core.joinWebRTCButton.disabled = false;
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
    return decodePackedStatusValues(value).flatMap((status, index) =>
        status === core.AttendanceStatus.UNPROCESSED ? [] : [[index, status]]
    );
}

function decodePackedStatusValues(value: string): core.AttendanceStatus[] {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const requiredBytes = Math.ceil(core.state.records.length / 4);
    if (binary.length < requiredBytes) throw new Error("This QR code does not contain all attendance statuses.");
    return core.state.records.map((_, index) => {
        const statusCode = binary.charCodeAt(Math.floor(index / 4)) >> ((index % 4) * 2) & 3;
        return core.codeStatuses[statusCode];
    });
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

function isRemovedStudentIndices(value: unknown): value is number[] {
    return Array.isArray(value)
        && value.every((index) =>
            typeof index === "number"
            && Number.isInteger(index)
            && index >= 0
            && index < core.state.records.length
        );
}

function getLiveStatusState(): LiveStatusState {
    return {
        attendance: core.state.records.map((record) => core.getAttendanceStatus(record)),
        inspection: core.getEventInspectionTeams().map((team) =>
            core.getTeamInspectionStatus(team.teamCode, team.division)
        ),
        removedStudents: core.state.records.map((record) => core.isStudentRemoved(record)),
    };
}

function resetLiveRevisionState(statusState: LiveStatusState): void {
    liveRevisionEventId = core.state.eventId;
    liveRevisionCounter = 0;
    const initialRevision = (): core.LiveSyncRevision => ({ counter: 0, deviceId: "" });
    liveAttendanceRevisions = statusState.attendance.map(initialRevision);
    liveInspectionRevisions = statusState.inspection.map(initialRevision);
    liveRemovedStudentRevisions = statusState.removedStudents.map(initialRevision);
    observedLiveStatusState = statusState;
}

function ensureLiveRevisionState(): LiveStatusState {
    const statusState = getLiveStatusState();
    if (liveRevisionEventId !== core.state.eventId
        || liveAttendanceRevisions.length !== statusState.attendance.length
        || liveInspectionRevisions.length !== statusState.inspection.length
        || liveRemovedStudentRevisions.length !== statusState.removedStudents.length
        || !observedLiveStatusState) {
        resetLiveRevisionState(statusState);
    }
    return statusState;
}

function captureLiveSyncRevisions(): core.LiveSyncRevisions {
    const current = ensureLiveRevisionState();
    const previous = observedLiveStatusState!;
    const nextRevision = (): core.LiveSyncRevision => {
        liveRevisionCounter += 1;
        return { counter: liveRevisionCounter, deviceId: core.state.deviceId };
    };
    current.attendance.forEach((status, index) => {
        if (status !== previous.attendance[index]) liveAttendanceRevisions[index] = nextRevision();
    });
    current.inspection.forEach((status, index) => {
        if (status !== previous.inspection[index]) liveInspectionRevisions[index] = nextRevision();
    });
    current.removedStudents.forEach((removed, index) => {
        if (removed !== previous.removedStudents[index]) liveRemovedStudentRevisions[index] = nextRevision();
    });
    observedLiveStatusState = current;
    return encodeLiveSyncRevisions({
        attendance: liveAttendanceRevisions,
        inspection: liveInspectionRevisions,
        removedStudents: liveRemovedStudentRevisions,
    });
}

function encodeLiveSyncRevisions(revisions: InternalLiveSyncRevisions): core.LiveSyncRevisions {
    const devices: string[] = [];
    const deviceIndices = new Map<string, number>();
    const encode = (items: core.LiveSyncRevision[]): core.LiveSyncRevisionEntry[] =>
        items.flatMap((revision, index) => {
            if (revision.counter === 0) return [];
            let deviceIndex = deviceIndices.get(revision.deviceId);
            if (deviceIndex === undefined) {
                deviceIndex = devices.length;
                devices.push(revision.deviceId);
                deviceIndices.set(revision.deviceId, deviceIndex);
            }
            return [[index, revision.counter, deviceIndex]];
        });
    return {
        devices,
        attendance: encode(revisions.attendance),
        inspection: encode(revisions.inspection),
        removedStudents: encode(revisions.removedStudents),
    };
}

function isValidLiveSyncRevisionEntries(
    value: unknown,
    expectedLength: number,
    deviceCount: number,
): value is core.LiveSyncRevisionEntry[] {
    if (!Array.isArray(value)) return false;
    let previousIndex = -1;
    return value.every((entry) => {
        if (!Array.isArray(entry)
            || entry.length !== 3
            || !Number.isSafeInteger(entry[0])
            || entry[0] < 0
            || entry[0] >= expectedLength
            || entry[0] <= previousIndex
            || !Number.isSafeInteger(entry[1])
            || entry[1] < 1
            || entry[1] > Number.MAX_SAFE_INTEGER
            || !Number.isSafeInteger(entry[2])
            || entry[2] < 0
            || entry[2] >= deviceCount) return false;
        previousIndex = entry[0];
        return true;
    });
}

function isValidLiveSyncMetadata(payload: core.ParsedSyncPayload): boolean {
    if (payload.live === undefined) return true;
    if (!payload.live || typeof payload.live !== "object"
        || !Number.isSafeInteger(payload.live.sequence)
        || payload.live.sequence < 1
        || !payload.live.revisions
        || typeof payload.live.revisions !== "object"
        || !Array.isArray(payload.live.revisions.devices)
        || payload.live.revisions.devices.length > 256
        || !payload.live.revisions.devices.every((deviceId) =>
            typeof deviceId === "string" && deviceId.length > 0 && deviceId.length <= 128
        )
        || new Set(payload.live.revisions.devices).size !== payload.live.revisions.devices.length) return false;
    const permissive = payload.m === "permissive";
    return isValidLiveSyncRevisionEntries(
        payload.live.revisions.attendance,
        permissive ? 0 : core.state.records.length,
        payload.live.revisions.devices.length,
    )
        && isValidLiveSyncRevisionEntries(
            payload.live.revisions.inspection,
            core.getEventInspectionTeams().length,
            payload.live.revisions.devices.length,
        )
        && isValidLiveSyncRevisionEntries(
            payload.live.revisions.removedStudents,
            permissive ? 0 : core.state.records.length,
            payload.live.revisions.devices.length,
        );
}

function decodeLiveSyncRevisionEntries(
    entries: core.LiveSyncRevisionEntry[],
    devices: string[],
    expectedLength: number,
): core.LiveSyncRevision[] {
    const revisions = Array.from({ length: expectedLength }, () => ({ counter: 0, deviceId: "" }));
    entries.forEach(([index, counter, deviceIndex]) => {
        revisions[index] = { counter, deviceId: devices[deviceIndex] };
    });
    return revisions;
}

function decodeLiveSyncRevisions(
    revisions: core.LiveSyncRevisions,
    accessLevel: core.AccessLevel,
): InternalLiveSyncRevisions {
    const permissive = accessLevel === "permissive";
    const decoded = {
        attendance: decodeLiveSyncRevisionEntries(
            revisions.attendance,
            revisions.devices,
            permissive ? 0 : core.state.records.length,
        ),
        inspection: decodeLiveSyncRevisionEntries(
            revisions.inspection,
            revisions.devices,
            core.getEventInspectionTeams().length,
        ),
        removedStudents: decodeLiveSyncRevisionEntries(
            revisions.removedStudents,
            revisions.devices,
            permissive ? 0 : core.state.records.length,
        ),
    };
    Object.values(decoded).flat().forEach((revision) => {
        liveRevisionCounter = Math.max(liveRevisionCounter, revision.counter);
    });
    return decoded;
}

function storeIncomingRevision(
    current: core.LiveSyncRevision[],
    index: number,
    incoming: core.LiveSyncRevision,
): void {
    if (compareLiveSyncRevisions(incoming, current[index]) > 0) {
        current[index] = { ...incoming };
    }
    liveRevisionCounter = Math.max(liveRevisionCounter, incoming.counter);
}

function mergeIncomingLiveRevisions(payload: core.ParsedSyncPayload): void {
    const metadata = payload.live;
    if (!metadata || !isValidLiveSyncMetadata(payload)) return;
    if (payload.m !== "confidential" && payload.m !== "permissive") return;
    const incomingRevisions = decodeLiveSyncRevisions(metadata.revisions, payload.m);
    const statusState = ensureLiveRevisionState();
    const incomingAttendance = payload.m === "confidential"
        ? decodePackedStatusValues(payload.s || "")
        : [];
    incomingAttendance.forEach((status, index) => {
        if (status === statusState.attendance[index]) {
            storeIncomingRevision(
                liveAttendanceRevisions,
                index,
                incomingRevisions.attendance[index],
            );
        }
    });
    if (typeof payload.i === "string") {
        const teams = core.getEventInspectionTeams();
        const inspectionStatuses = unpackInspectionStatuses(payload.i, teams.length);
        inspectionStatuses.forEach((code, index) => {
            const status = inspectionStatusCodes[code];
            if (status === statusState.inspection[index]) {
                storeIncomingRevision(
                    liveInspectionRevisions,
                    index,
                    incomingRevisions.inspection[index],
                );
            }
        });
    }
    if (payload.m === "confidential") {
        const removedStudents = new Set(payload.r || []);
        statusState.removedStudents.forEach((removed, index) => {
            if (removed === removedStudents.has(index)) {
                storeIncomingRevision(
                    liveRemovedStudentRevisions,
                    index,
                    incomingRevisions.removedStudents[index],
                );
            }
        });
    }
    observedLiveStatusState = getLiveStatusState();
}

function markResolvedAttendanceRevisions(keys: string[]): void {
    ensureLiveRevisionState();
    const recordIndices = new Set(keys.flatMap((key) => {
        const index = core.state.records.findIndex((record) => core.attendanceKey(record) === key);
        return index < 0 ? [] : [index];
    }));
    recordIndices.forEach((index) => {
        liveRevisionCounter += 1;
        liveAttendanceRevisions[index] = {
            counter: liveRevisionCounter,
            deviceId: core.state.deviceId,
        };
    });
    observedLiveStatusState = getLiveStatusState();
}

async function refreshSyncQr(): Promise<void> {
    const payload = await createSyncPayload();
    await QRCode.toCanvas(core.syncCanvas, payload, { errorCorrectionLevel: "M", margin: 2, width: 320 });
}

const liveSnapshotPrefix = "vex-sync:";
const liveKeepAlivePrefix = "vex-live:";
const livePermissiveAccessMessage = "vex-access:permissive";
const liveAuthChallengePrefix = "vex-auth-challenge:";
const liveAuthResponsePrefix = "vex-auth-response:";
const liveAuthAcceptedMessage = "vex-auth-accepted";
const liveHeartbeatMessage = `${liveKeepAlivePrefix}heartbeat`;
const liveProbeMessage = `${liveKeepAlivePrefix}probe`;
const livePongMessage = `${liveKeepAlivePrefix}pong`;
const liveResyncRequestMessage = `${liveKeepAlivePrefix}resync`;
const legacyLivePingMessage = `${liveKeepAlivePrefix}ping`;
const liveDeviceCountPrefix = "vex-devices:";
const liveOfferPrefix = "vex-offer:";
const liveAnswerPrefix = "vex-answer:";
const liveOfferCompressedPrefix = "vex-o2:";
const liveAnswerCompressedPrefix = "vex-a2:";

function setLiveSyncStatus(message: string, connected: boolean = false): void {
    core.liveSyncStatus.textContent = message;
    core.liveSyncStatus.classList.toggle("connected", connected);
}

function getCompressionStreamConstructor(): core.CompressionStreamConstructor | undefined {
    return (globalThis as unknown as { CompressionStream?: core.CompressionStreamConstructor }).CompressionStream;
}

function getDecompressionStreamConstructor(): core.DecompressionStreamConstructor | undefined {
    return (globalThis as unknown as { DecompressionStream?: core.DecompressionStreamConstructor }).DecompressionStream;
}

function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function isRTCSdpType(value: unknown): value is RTCSdpType {
    return value === "offer"
        || value === "pranswer"
        || value === "answer"
        || value === "rollback";
}

async function compressLiveQrPayload(payload: core.LiveOfferPayload | core.LiveAnswerPayload): Promise<{ prefix: "gzip" | "plain"; value: string }> {
    const CompressionStreamImpl = getCompressionStreamConstructor();
    if (!CompressionStreamImpl) throw new Error("Gzip QR compression is not supported by this browser.");
    const compact = payload.t === "webrtc-offer"
        ? ["o", payload.e, payload.h, payload.ih || "", payload.session, payload.sdp.type, payload.sdp.sdp || ""]
        : ["a", payload.e, payload.h, payload.m || "", payload.session, payload.sdp.type, payload.sdp.sdp || ""];
    const json = JSON.stringify(compact);
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStreamImpl("gzip"));
    return { prefix: "gzip", value: bytesToBase64Url(new Uint8Array(await new Response(stream).arrayBuffer())) };
}

async function decompressLiveQrPayload(value: string, compressed: boolean): Promise<core.LiveOfferPayload | core.LiveAnswerPayload> {
    const bytes = base64UrlToBytes(value);
    const DecompressionStreamImpl = getDecompressionStreamConstructor();
    if (!compressed || !DecompressionStreamImpl) {
        return JSON.parse(new TextDecoder().decode(bytes)) as core.LiveOfferPayload | core.LiveAnswerPayload;
    }

    const exactBytes = new Uint8Array(bytes.byteLength);
    exactBytes.set(bytes);
    const stream = new Blob([exactBytes]).stream().pipeThrough(new DecompressionStreamImpl("gzip"));
    const json = await new Response(stream).text();
    const compact = JSON.parse(json) as unknown[];
    const isOffer = compact[0] === "o";
    const isAnswer = compact[0] === "a";
    const isNewShape = compact.length === 7 && (isOffer || isAnswer);
    const isLegacyShape = compact.length === 6 && (isOffer || isAnswer);
    const kind = compact[0];
    const eventId = compact[1];
    const hashPrefix = compact[2];
    const offerInspectionHash = isOffer && isNewShape ? compact[3] : undefined;
    const answerAccessLevel = isAnswer && isNewShape ? compact[3] : undefined;
    const session = compact[isNewShape ? 4 : 3];
    const sdpType = compact[isNewShape ? 5 : 4];
    const sdp = compact[isNewShape ? 6 : 5];
    if ((!isNewShape && !isLegacyShape)
        || typeof eventId !== "string"
        || typeof hashPrefix !== "string"
        || typeof session !== "string"
        || !isRTCSdpType(sdpType)
        || typeof sdp !== "string"
        || (isOffer && isNewShape && typeof offerInspectionHash !== "string")
        || (isAnswer && isNewShape
            && answerAccessLevel !== ""
            && answerAccessLevel !== "confidential"
            && answerAccessLevel !== "permissive")) {
        throw new Error("The compressed live-sync QR code is invalid.");
    }
    return isOffer
        ? {
            t: "webrtc-offer",
            v: 1,
            e: eventId,
            h: hashPrefix,
            ...(typeof offerInspectionHash === "string" ? { ih: offerInspectionHash } : {}),
            session,
            sdp: { type: sdpType, sdp },
        }
        : {
            t: "webrtc-answer",
            v: 1,
            e: eventId,
            h: hashPrefix,
            ...(answerAccessLevel === "confidential" || answerAccessLevel === "permissive"
                ? { m: answerAccessLevel }
                : {}),
            session,
            sdp: { type: sdpType, sdp },
        };
}

function showLiveSyncSuccess(message: string): void {
    core.liveSyncSuccessMessage.textContent = message;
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

function setLiveSyncIndicator(active: boolean, detail: string, deviceCount: number = 0): void {
    core.liveSyncIndicator.hidden = !active;
    core.liveSyncIndicator.setAttribute("aria-label", detail);
    core.liveSyncIndicator.title = detail;
    core.liveSyncDeviceCount.textContent = String(deviceCount);
}

function getOpenHostChannelCount(): number {
    return [...hostChannels.values()].filter((channel) => channel.readyState === "open").length;
}

function broadcastLiveDeviceCount(): void {
    if (liveRole !== LiveSyncRole.HOST) return;
    const connectedClientCount = getOpenHostChannelCount();
    if (!connectedClientCount) {
        setLiveSyncIndicator(false, "Live sync inactive");
        return;
    }
    const count = connectedClientCount + 1;
    setLiveSyncIndicator(true, `${count} devices connected`, count);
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

function createLivePeerSyncState(): LivePeerSyncState {
    return {
        nextOutboundSequence: 1,
        lastSentSequence: 0,
        lastReceivedSequence: 0,
        initialSnapshotPending: false,
    };
}

function createLiveHeartbeat(state: LivePeerSyncState): string {
    return `${liveHeartbeatMessage}:${state.lastSentSequence}:${state.lastReceivedSequence}`;
}

function parseLiveHeartbeat(message: string): { sent: number; received: number } | null {
    if (message === liveHeartbeatMessage) return { sent: 0, received: 0 };
    const prefix = `${liveHeartbeatMessage}:`;
    if (!message.startsWith(prefix)) return null;
    const [sentText, receivedText, ...extra] = message.slice(prefix.length).split(":");
    const sent = Number(sentText);
    const received = Number(receivedText);
    if (extra.length
        || !Number.isSafeInteger(sent)
        || sent < 0
        || !Number.isSafeInteger(received)
        || received < 0) return null;
    return { sent, received };
}

function handleLiveHeartbeat(
    channel: RTCDataChannel,
    state: LivePeerSyncState,
    message: string,
    hostSession?: string,
): void {
    const heartbeat = parseLiveHeartbeat(message);
    if (!heartbeat) return;
    if (heartbeat.sent > state.lastReceivedSequence) {
        channel.send(liveResyncRequestMessage);
    }
    if (heartbeat.received < state.lastSentSequence) {
        void broadcastLiveSnapshot(hostSession).catch((syncError) => {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        });
    }
    if (hostSession) channel.send(createLiveHeartbeat(state));
}

function recordHostKeepAlive(session: string): void {
    const state = hostKeepAliveStates.get(session);
    if (!state) return;
    state.lastReceivedAt = Date.now();
    state.probeAttempts = 0;
    if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    state.probeTimer = null;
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
                if (state.probeTimer !== null || now - state.lastReceivedAt < liveKeepAliveTimeoutMs) return;
                sendHostKeepAliveProbe(session, state);
            });
        }, liveKeepAliveCheckIntervalMs);
    } else {
        if (liveClientHeartbeatTimer !== null) return;
        liveClientHeartbeatTimer = window.setInterval(() => {
            if (clientChannel?.readyState !== "open") return;
            if (!clientSyncState) clientSyncState = createLivePeerSyncState();
            clientChannel.send(createLiveHeartbeat(clientSyncState));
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
            setLiveSyncIndicator(
                true,
                message,
                liveRole === LiveSyncRole.HOST ? getOpenHostChannelCount() + 1 : 1,
            );
            showLiveSyncSuccess(message);
            startLiveKeepAlive();
        } else if (peer.connectionState === "disconnected" || peer.connectionState === "failed") {
            const connectedClientCount = getOpenHostChannelCount();
            if (liveRole === LiveSyncRole.HOST && connectedClientCount) {
                setLiveSyncStatus(
                    `Live host: ${connectedClientCount} device${connectedClientCount === 1 ? "" : "s"} connected`,
                    true,
                );
                setLiveSyncIndicator(true, "Live host has connected devices", connectedClientCount + 1);
            } else {
                setLiveSyncStatus("Live sync disconnected");
                setLiveSyncIndicator(false, "Live sync inactive");
                stopLiveKeepAlive();
            }
        }
    });
}

async function broadcastLiveSnapshot(targetSession?: string): Promise<void> {
    announcePermissiveLiveAccess();
    if (core.syncRuntime.liveApplyingSnapshot || liveRole === null) return;
    if (liveRole === LiveSyncRole.HOST && !getOpenHostChannelCount()) return;
    if (liveRole === LiveSyncRole.CLIENT && clientChannel?.readyState !== "open") return;
    const revisions = captureLiveSyncRevisions();
    const parsedSnapshot = JSON.parse(await createSyncPayload()) as core.SyncPayload;
    parsedSnapshot.live = { sequence: 0, revisions };
    if (liveRole === LiveSyncRole.HOST) {
        const permissiveSnapshot = parsedSnapshot.m === "permissive"
            ? parsedSnapshot
            : createPermissiveLiveSnapshot(parsedSnapshot, await core.getInspectionDatasetHash());
        hostChannels.forEach((channel, session) => {
            if (targetSession && session !== targetSession) return;
            if (channel.readyState !== "open") return;
            const accessLevel = hostPeerAccessLevels.get(session);
            if (accessLevel === undefined || accessLevel === null) return;
            const syncState = hostSyncStates.get(session);
            if (!syncState) return;
            const peerSnapshot = accessLevel === "permissive"
                ? permissiveSnapshot
                : parsedSnapshot;
            const sequence = syncState.nextOutboundSequence++;
            syncState.lastSentSequence = sequence;
            peerSnapshot.live = {
                sequence,
                revisions: peerSnapshot.live!.revisions,
            };
            channel.send(liveSnapshotPrefix + JSON.stringify(peerSnapshot));
        });
    } else if (clientChannel?.readyState === "open") {
        if (!clientSyncState) clientSyncState = createLivePeerSyncState();
        const clientSnapshot = core.state.accessLevel === "confidential"
            && liveClientAccessLevel === "permissive"
            ? createPermissiveLiveSnapshot(
                parsedSnapshot,
                await core.getInspectionDatasetHash(),
            )
            : parsedSnapshot;
        const sequence = clientSyncState.nextOutboundSequence++;
        clientSyncState.lastSentSequence = sequence;
        clientSnapshot.live = {
            sequence,
            revisions: clientSnapshot.live?.revisions || revisions,
        };
        clientChannel.send(liveSnapshotPrefix + JSON.stringify(clientSnapshot));
    }
}

function applyVersionedInspectionStatuses(
    value: string | undefined,
    revisions: core.LiveSyncRevision[],
    sourceDevice: core.SyncDevice,
    preserveNotInspected: boolean,
): void {
    if (value === undefined) return;
    const teams = core.getEventInspectionTeams();
    const statusCodes = unpackInspectionStatuses(value, teams.length);
    let changed = false;
    teams.forEach((team, index) => {
        const incoming = inspectionStatusCodes[statusCodes[index]];
        if (preserveNotInspected && incoming === core.InspectionStatus.NOT_INSPECTED) return;
        const incomingRevision = revisions[index];
        if (compareLiveSyncRevisions(incomingRevision, liveInspectionRevisions[index]) <= 0) return;
        if (core.getTeamInspectionStatus(team.teamCode, team.division) !== incoming) {
            core.setInspectionStatus(team.teamCode, team.division, incoming, "live-sync", sourceDevice);
            changed = true;
        }
        storeIncomingRevision(liveInspectionRevisions, index, incomingRevision);
    });
    if (changed) core.saveInspection();
}

function applyVersionedRemovedStudents(
    removedIndices: number[],
    revisions: core.LiveSyncRevision[],
    sourceDevice: core.SyncDevice,
): void {
    const incomingRemoved = new Set(removedIndices);
    const mergedRemoved = new Set(core.getRemovedStudentIndices());
    let changed = false;
    core.state.records.forEach((record, index) => {
        const incomingRevision = revisions[index];
        if (compareLiveSyncRevisions(incomingRevision, liveRemovedStudentRevisions[index]) <= 0) return;
        const incoming = incomingRemoved.has(index);
        if (core.isStudentRemoved(record) !== incoming) {
            changed = true;
            if (incoming) mergedRemoved.add(index);
            else mergedRemoved.delete(index);
        }
        storeIncomingRevision(liveRemovedStudentRevisions, index, incomingRevision);
    });
    if (changed) core.mergeRemovedStudentIndices([...mergedRemoved], "live-sync", sourceDevice);
}

function acknowledgeReceivedSnapshot(
    state: LivePeerSyncState | null,
    sequence: number | undefined,
): void {
    if (!state || sequence === undefined) return;
    state.lastReceivedSequence = Math.max(state.lastReceivedSequence, sequence);
}

async function receiveLiveSnapshot(raw: string, sourceSession?: string): Promise<void> {
    if (liveRole === LiveSyncRole.HOST
        && (!sourceSession || !hostChannels.has(sourceSession))) return;
    if (liveRole === LiveSyncRole.CLIENT && !clientChannel) return;
    core.syncRuntime.liveApplyingSnapshot = true;
    try {
        const payload = JSON.parse(raw) as core.ParsedSyncPayload;
        if (!isValidLiveSyncMetadata(payload)) {
            throw new Error("This live sync snapshot has invalid revision metadata.");
        }
        const hostSyncState = liveRole === LiveSyncRole.HOST && sourceSession
            ? hostSyncStates.get(sourceSession)
            : null;
        const peerSyncState = hostSyncState || (liveRole === LiveSyncRole.CLIENT ? clientSyncState : null);
        const sequence = payload.live?.sequence;
        if (sequence !== undefined && peerSyncState
            && sequence <= peerSyncState.lastReceivedSequence) return;
        if (liveRole === LiveSyncRole.HOST
            && sourceSession
            && payload.m === "confidential"
            && hostPeerAccessLevels.get(sourceSession) !== "confidential") return;
        if (liveRole === LiveSyncRole.CLIENT
            && core.state.accessLevel === "permissive"
            && payload.m === "confidential") return;
        const initialHostSnapshot = hostSyncState?.initialSnapshotPending === true;
        const initialClientSnapshot = liveRole === LiveSyncRole.CLIENT
            && clientSyncState?.initialSnapshotPending === true;
        if (payload.m === "permissive" || initialHostSnapshot) {
            await applySyncPayload(raw, initialHostSnapshot, true);
        } else {
            await applyLiveSnapshot(raw, true, initialClientSnapshot);
        }
        mergeIncomingLiveRevisions(payload);
        acknowledgeReceivedSnapshot(peerSyncState, sequence);
        if (initialHostSnapshot && hostSyncState) hostSyncState.initialSnapshotPending = false;
        if (initialClientSnapshot && clientSyncState) clientSyncState.initialSnapshotPending = false;
    } finally {
        core.syncRuntime.liveApplyingSnapshot = false;
    }
    if (liveRole === LiveSyncRole.HOST) await broadcastLiveSnapshot();
}

function enqueueLiveSnapshot(raw: string, sourceSession?: string): void {
    const state = liveRole === LiveSyncRole.HOST && sourceSession
        ? hostSyncStates.get(sourceSession)
        : liveRole === LiveSyncRole.CLIENT ? clientSyncState : null;
    if (!state) return;
    liveSnapshotReceiveQueue = liveSnapshotReceiveQueue
        .then(() => receiveLiveSnapshot(raw, sourceSession))
        .catch((syncError: unknown) => {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        });
}

async function verifyLivePeerAccess(
    session: string,
    channel: RTCDataChannel,
    proof: string,
): Promise<void> {
    const challenge = hostAuthChallenges.get(session);
    const proofKey = core.state.liveSyncProofKey;
    if (!challenge || !proofKey) return;
    const valid = await verifyLiveSyncProof(
        proofKey,
        core.state.eventId,
        session,
        challenge,
        proof,
    );
    if (!valid
        || hostAuthChallenges.get(session) !== challenge
        || channel.readyState !== "open"
        || core.state.accessLevel !== "confidential"
        || core.state.liveSyncProofKey !== proofKey) return;
    hostAuthChallenges.delete(session);
    hostPeerAccessLevels.set(session, "confidential");
    channel.send(liveAuthAcceptedMessage);
    await broadcastLiveSnapshot();
}

function configureHostChannel(session: string, channel: RTCDataChannel): void {
    const syncState = createLivePeerSyncState();
    hostSyncStates.set(session, syncState);
    hostChannels.set(session, channel);
    channel.addEventListener("open", () => {
        syncState.initialSnapshotPending = true;
        hostKeepAliveStates.set(session, {
            lastReceivedAt: Date.now(),
            probeAttempts: 0,
            probeTimer: null,
        });
        const connectedClientCount = getOpenHostChannelCount();
        const message = `Live host: ${connectedClientCount} device${connectedClientCount === 1 ? "" : "s"} connected`;
        setLiveSyncStatus(message, true);
        setLiveSyncIndicator(true, message, connectedClientCount + 1);
        broadcastLiveDeviceCount();
        showLiveSyncSuccess(message);
        const challenge = Array.from(
            crypto.getRandomValues(new Uint8Array(32)),
            (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
        hostAuthChallenges.set(session, challenge);
        channel.send(liveAuthChallengePrefix + challenge);
        startLiveKeepAlive();
        void broadcastLiveSnapshot();
        void createLiveHostOffer().catch((liveError) => {
            core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
        });
    });
    channel.addEventListener("close", () => {
        hostChannels.delete(session);
        hostSyncStates.delete(session);
        hostPeers.delete(session);
        hostPeerAccessLevels.delete(session);
        hostAuthChallenges.delete(session);
        acceptedHostAnswers.delete(session);
        clearHostKeepAliveState(session);
        broadcastLiveDeviceCount();
        const connectedClientCount = getOpenHostChannelCount();
        setLiveSyncStatus(connectedClientCount
            ? `Live host: ${connectedClientCount} device${connectedClientCount === 1 ? "" : "s"} connected`
            : "Live sync disconnected");
        if (!connectedClientCount) stopLiveKeepAlive();
    });
    channel.addEventListener("message", (event) => {
        const message = String(event.data);
        if (message === livePermissiveAccessMessage) {
            hostAuthChallenges.delete(session);
            if (hostPeerAccessLevels.get(session) !== "permissive") {
                hostPeerAccessLevels.set(session, "permissive");
                void broadcastLiveSnapshot().catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
            }
            return;
        }
        if (message.startsWith(liveAuthResponsePrefix)) {
            void verifyLivePeerAccess(session, channel, message.slice(liveAuthResponsePrefix.length))
                .catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
            return;
        }
        if (message === liveHeartbeatMessage || message.startsWith(`${liveHeartbeatMessage}:`)) {
            recordHostKeepAlive(session);
            handleLiveHeartbeat(channel, syncState, message, session);
            return;
        }
        if (message === livePongMessage || message === legacyLivePingMessage) {
            recordHostKeepAlive(session);
            return;
        }
        if (message === liveResyncRequestMessage) {
            void broadcastLiveSnapshot(session).catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
            return;
        }
        if (message.startsWith(liveKeepAlivePrefix)) return;
        if (!message.startsWith(liveSnapshotPrefix)) return;
        enqueueLiveSnapshot(message.slice(liveSnapshotPrefix.length), session);
    });
}

async function createLiveHostOffer(): Promise<void> {
    requireConfidentialAccess();
    if (!core.state.eventId || !core.state.records.length) throw new Error("Select an event before hosting live sync.");
    liveRole = LiveSyncRole.HOST;
    core.hostWebRTCButton.disabled = true;
    core.joinWebRTCButton.disabled = true;
    core.disconnectWebRTCButton.disabled = false;
    core.liveRoleInstructions.hidden = false;
    core.liveQrPanel.hidden = false;
    core.liveScannerPanel.hidden = false;
    core.regenerateLiveQrButton.hidden = false;
    core.liveRoleTitle.textContent = "Host instructions";
    core.liveRoleHelp.textContent = "Connect the guest device to this device's hotspot, then scan this QR code with the guest device.";
    core.liveSyncCanvas.hidden = false;
    const peer = new RTCPeerConnection();
    getLivePeerRole(peer);
    const session = crypto.randomUUID();
    const channel = peer.createDataChannel("attendance");
    configureHostChannel(session, channel);
    hostPeers.set(session, peer);
    peer.addEventListener("connectionstatechange", () => {
        if (peer.connectionState === "failed" || peer.connectionState === "closed") {
            hostPeers.delete(session);
            hostSyncStates.delete(session);
            hostPeerAccessLevels.delete(session);
            hostAuthChallenges.delete(session);
            acceptedHostAnswers.delete(session);
            clearHostKeepAliveState(session);
            if (channel.readyState === "open" || channel.readyState === "connecting") channel.close();
            if (!getOpenHostChannelCount()) stopLiveKeepAlive();
        }
    });
    await peer.setLocalDescription(await peer.createOffer());
    await waitForIceGathering(peer);
    if (!peer.localDescription) throw new Error("Live sync could not create an offer.");
    const payload: core.LiveOfferPayload = {
        t: "webrtc-offer",
        v: 1,
        e: core.state.eventId,
        h: await core.getDatasetHash(),
        ih: await core.getInspectionDatasetHash(),
        session,
        sdp: peer.localDescription.toJSON(),
    };
    const compressed = await compressLiveQrPayload(payload);
    if (compressed.prefix !== "gzip") throw new Error("Gzip QR compression is required for live sync.");
    const offerQr = liveOfferCompressedPrefix + compressed.value;
    await QRCode.toCanvas(core.liveSyncCanvas, offerQr, {
        errorCorrectionLevel: "L",
        margin: 2,
        width: 420,
    });
    const connectedDevices = getOpenHostChannelCount();
    core.liveSyncMessage.textContent = connectedDevices
        ? `${connectedDevices} device${connectedDevices === 1 ? "" : "s"} connected. Let another device scan this offer.`
        : "Let a device scan this live-sync offer.";
    setLiveSyncStatus(
        connectedDevices
            ? `Live host: ${connectedDevices} device${connectedDevices === 1 ? "" : "s"} connected`
            : "Live host offer ready",
        connectedDevices > 0,
    );
}

async function joinLiveHostOffer(raw: string, compressed: boolean = false): Promise<void> {
    if (!core.state.accessLevel) throw new Error("Enter an event password before joining live sync.");
    const payload = (compressed
        ? await decompressLiveQrPayload(raw, true)
        : JSON.parse(raw)) as core.LiveOfferPayload;
    if (payload.t !== "webrtc-offer"
        || payload.v !== 1
        || payload.e !== core.state.eventId
        || typeof payload.session !== "string"
        || !payload.sdp) {
        throw new Error("This live-sync offer is not valid for the selected event.");
    }
    const expectedHash = core.state.accessLevel === "confidential"
        ? await core.getDatasetHash()
        : await core.getInspectionDatasetHash();
    const offeredHash = core.state.accessLevel === "confidential" ? payload.h : payload.ih;
    if (offeredHash !== expectedHash) {
        throw new Error(core.state.accessLevel === "permissive"
            ? "This live-sync offer does not match the inspection data on this device."
            : "The live-sync data.csv fingerprint does not match this device.");
    }
    liveClientAccessLevel = core.state.accessLevel;
    liveClientSession = payload.session;
    liveRole = LiveSyncRole.CLIENT;
    core.hostWebRTCButton.disabled = true;
    core.joinWebRTCButton.disabled = true;
    core.disconnectWebRTCButton.disabled = false;
    core.liveRoleInstructions.hidden = false;
    core.liveQrPanel.hidden = false;
    core.regenerateLiveQrButton.hidden = true;
    core.liveRoleTitle.textContent = "Guest instructions";
    core.liveRoleHelp.textContent = "Keep this scanner open. After the host offer is scanned, show the answer QR code to the host.";
    clientChannel = null;
    clientSyncState = null;
    clientPeer?.close();
    clientSyncState = createLivePeerSyncState();
    clientPeer = new RTCPeerConnection();
    getLivePeerRole(clientPeer);
    clientPeer.addEventListener("datachannel", (event) => {
        const channel = event.channel;
        clientChannel = channel;
        channel.addEventListener("open", () => {
            if (clientChannel !== channel) return;
            setLiveSyncStatus("Connected to live host", true);
            setLiveSyncIndicator(true, "Connected to live host", 1);
            if (clientSyncState) clientSyncState.initialSnapshotPending = true;
            startLiveKeepAlive();
            void broadcastLiveSnapshot();
        });
        channel.addEventListener("close", () => {
            if (clientChannel !== channel) return;
            clientChannel = null;
            liveClientSession = null;
            clientSyncState = null;
            setLiveSyncStatus("Live sync disconnected");
            setLiveSyncIndicator(false, "Live sync inactive");
            stopLiveKeepAlive();
        });
        channel.addEventListener("message", (messageEvent) => {
            if (clientChannel !== channel) return;
            const message = String(messageEvent.data);
            if (message.startsWith(liveAuthChallengePrefix)) {
                const challenge = message.slice(liveAuthChallengePrefix.length);
                if (!/^[0-9a-f]{64}$/.test(challenge)) return;
                const proofKey = core.state.liveSyncProofKey;
                const session = liveClientSession;
                if (liveClientAccessLevel !== "confidential"
                    || core.state.accessLevel !== "confidential"
                    || !proofKey
                    || !session) {
                    setLiveSyncStatus("Connected with inspection-only live sync", true);
                    requestPermissiveLiveScope(true);
                    void broadcastLiveSnapshot().catch((syncError) => {
                        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                    });
                    return;
                }
                void createLiveSyncProof(proofKey, core.state.eventId, session, challenge)
                    .then((proof) => {
                        if (clientChannel !== channel
                            || channel.readyState !== "open"
                            || liveClientAccessLevel !== "confidential"
                            || core.state.accessLevel !== "confidential"
                            || core.state.liveSyncProofKey !== proofKey
                            || liveClientSession !== session) return;
                        channel.send(liveAuthResponsePrefix + proof);
                    })
                    .catch((authError) => {
                        core.showErrorPopup(authError instanceof Error ? authError.message : String(authError));
                    });
                return;
            }
            if (message === liveProbeMessage || message === legacyLivePingMessage) {
                if (channel.readyState === "open") channel.send(livePongMessage);
                return;
            }
            if (message === liveHeartbeatMessage || message.startsWith(`${liveHeartbeatMessage}:`)) {
                if (clientSyncState) handleLiveHeartbeat(channel, clientSyncState, message);
                return;
            }
            if (message === liveResyncRequestMessage) {
                void broadcastLiveSnapshot().catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
                return;
            }
            if (message === liveAuthAcceptedMessage) {
                if (liveClientAccessLevel === "confidential"
                    && core.state.accessLevel === "confidential"
                    && core.state.liveSyncProofKey) {
                    setLiveSyncStatus("Connected to live host", true);
                }
                void broadcastLiveSnapshot().catch((syncError) => {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                });
                return;
            }
            if (message.startsWith(liveKeepAlivePrefix)) return;
            if (message.startsWith(liveDeviceCountPrefix)) {
                const count = Number.parseInt(message.slice(liveDeviceCountPrefix.length), 10);
                if (Number.isFinite(count)) {
                    setLiveSyncIndicator(true, `${count} devices connected`, count);
                }
                return;
            }
            if (!message.startsWith(liveSnapshotPrefix)) return;
            enqueueLiveSnapshot(message.slice(liveSnapshotPrefix.length));
        });
    });
    await clientPeer.setRemoteDescription(payload.sdp);
    await clientPeer.setLocalDescription(await clientPeer.createAnswer());
    await waitForIceGathering(clientPeer);
    if (!clientPeer.localDescription) throw new Error("Live sync could not create an answer.");
    const answer: core.LiveAnswerPayload = {
        t: "webrtc-answer",
        v: 1,
        e: core.state.eventId,
        h: core.state.accessLevel === "confidential"
            ? await core.getDatasetHash()
            : await core.getInspectionDatasetHash(),
        m: core.state.accessLevel,
        session: payload.session,
        sdp: clientPeer.localDescription.toJSON(),
    };
    core.liveSyncCanvas.hidden = false;
    const compressedAnswer = await compressLiveQrPayload(answer);
    if (compressedAnswer.prefix !== "gzip") throw new Error("Gzip QR compression is required for live sync.");
    const answerQr = liveAnswerCompressedPrefix + compressedAnswer.value;
    await QRCode.toCanvas(core.liveSyncCanvas, answerQr, {
        errorCorrectionLevel: "L",
        margin: 2,
        width: 420,
    });
    core.liveSyncMessage.textContent = "Live-sync answer ready. Let the host scan this QR code.";
    showLiveSyncSuccess("Host offer scanned successfully. Show this answer QR to the host.");
}

async function acceptLiveHostAnswer(raw: string, compressed: boolean = false): Promise<void> {
    requireConfidentialAccess();
    if (liveRole !== LiveSyncRole.HOST) throw new Error("This device is not hosting live sync.");
    const payload = (compressed
        ? await decompressLiveQrPayload(raw, true)
        : JSON.parse(raw)) as core.LiveAnswerPayload;
    if (payload.t !== "webrtc-answer"
        || payload.v !== 1
        || payload.e !== core.state.eventId
        || typeof payload.session !== "string"
        || !payload.sdp) {
        throw new Error("This live-sync answer is not valid.");
    }
    const accessLevel = payload.m === undefined ? "confidential" : payload.m;
    if (accessLevel !== "confidential" && accessLevel !== "permissive") {
        throw new Error("This live-sync answer has an invalid access level.");
    }
    const expectedHash = accessLevel === "confidential"
        ? await core.getDatasetHash()
        : await core.getInspectionDatasetHash();
    if (payload.h !== expectedHash) {
        throw new Error(accessLevel === "permissive"
            ? "The live-sync inspection data fingerprint does not match this device."
            : "The live-sync data.csv fingerprint does not match this device.");
    }
    if (acceptedHostAnswers.has(payload.session)) return;
    const peer = hostPeers.get(payload.session);
    if (!peer) throw new Error("This live-sync answer does not match an active host offer.");
    hostPeerAccessLevels.set(payload.session, accessLevel === "confidential" ? null : "permissive");
    hostAuthChallenges.delete(payload.session);
    await peer.setRemoteDescription(payload.sdp);
    acceptedHostAnswers.add(payload.session);
    core.liveSyncMessage.textContent = "Connecting live-sync device...";
    showLiveSyncSuccess("Answer QR scanned successfully. Connecting to the live device...");
}

async function handleLiveQr(raw: string): Promise<boolean> {
    if (raw.startsWith(liveOfferCompressedPrefix)) {
        await joinLiveHostOffer(raw.slice(liveOfferCompressedPrefix.length), true);
        return true;
    }
    if (raw.startsWith(liveOfferPrefix)) {
        await joinLiveHostOffer(raw.slice(liveOfferPrefix.length));
        return true;
    }
    if (raw.startsWith(liveAnswerCompressedPrefix)) {
        await acceptLiveHostAnswer(raw.slice(liveAnswerCompressedPrefix.length), true);
        return true;
    }
    if (raw.startsWith(liveAnswerPrefix)) {
        await acceptLiveHostAnswer(raw.slice(liveAnswerPrefix.length));
        return true;
    }
    return false;
}

async function applyLiveSnapshot(raw: string, showChanges: boolean = true, initialGuest: boolean = false): Promise<void> {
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
        || !isValidLiveSyncMetadata(payload)
    ) {
        throw new Error("This live sync snapshot is not valid for the selected event.");
    }
    if (payload.live) ensureLiveRevisionState();
    const liveRevisions = payload.live && payload.m
        ? decodeLiveSyncRevisions(payload.live.revisions, payload.m)
        : null;
    const sourceDevice = payload.d;
    if (payload.h !== await core.getDatasetHash()) {
        throw new Error("The live sync data.csv fingerprint does not match this device.");
    }
    core.mergeEventNotes(payload.n, "live-sync", sourceDevice);
    if (liveRevisions) {
        applyVersionedRemovedStudents(payload.r, liveRevisions.removedStudents, sourceDevice);
        applyVersionedInspectionStatuses(
            payload.i,
            liveRevisions.inspection,
            sourceDevice,
            initialGuest,
        );
    } else {
        core.mergeRemovedStudentIndices(payload.r, "live-sync", sourceDevice);
        applyInspectionStatuses(payload.i, "live-sync", sourceDevice, initialGuest);
    }

    const statuses = decodePackedStatusValues(payload.s);
    const overridden: string[] = [];
    core.state.records.forEach((record, index) => {
        const incoming = statuses[index];
        const local = core.getAttendanceStatus(record);
        if (initialGuest && local !== incoming) {
            overridden.push(`${record.name}: ${local} -> ${incoming}`);
            return;
        }
        const incomingRevision = liveRevisions?.attendance[index];
        if (incomingRevision
            && compareLiveSyncRevisions(incomingRevision, liveAttendanceRevisions[index]) <= 0) return;
        if (local !== incoming) overridden.push(`${record.name}: ${local} -> ${incoming}`);
        core.setAttendanceStatus(record, incoming, "live-sync", sourceDevice);
        if (incomingRevision) {
            storeIncomingRevision(liveAttendanceRevisions, index, incomingRevision);
        }
    });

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
        || !isValidLiveSyncMetadata(payload)
    ) {
        throw new Error("This QR code is not valid for the selected event.");
    }
    if (live && payload.live) ensureLiveRevisionState();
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
    if (payload.h !== expectedHash) {
        throw new Error(payload.m === "permissive"
            ? "The inspection data fingerprint does not match this device."
            : "The data.csv fingerprint does not match this device.");
    }
    if (payload.m === "permissive") {
        const source = live ? "live-sync" : "qr-sync";
        if (live && payload.live) {
            const revisions = decodeLiveSyncRevisions(payload.live.revisions, payload.m);
            applyVersionedInspectionStatuses(
                payload.i,
                revisions.inspection,
                payload.d,
                liveInitial,
            );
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
    if (live && payload.live) {
        const revisions = decodeLiveSyncRevisions(payload.live.revisions, payload.m);
        applyVersionedInspectionStatuses(
            payload.i,
            revisions.inspection,
            sourceDevice,
            liveInitial,
        );
    } else {
        applyInspectionStatuses(
            payload.i,
            source,
            sourceDevice,
            liveInitial,
        );
    }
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
    void startSyncCamera(undefined, core.liveSyncVideo, core.liveCameraSelect, core.liveCameraSelectWrap, true)
        .then(() => { core.liveSyncVideo.hidden = false; })
        .then(() => createLiveHostOffer())
        .then(() => liveScanRunner?.())
        .catch((liveError) => {
            setLiveSyncStatus("Live sync could not start");
            core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
        });
});
core.joinWebRTCButton.addEventListener("click", () => {
    liveRole = LiveSyncRole.CLIENT;
    core.hostWebRTCButton.disabled = true;
    core.joinWebRTCButton.disabled = true;
    core.disconnectWebRTCButton.disabled = false;
    core.liveQrPanel.hidden = true;
    core.liveScannerPanel.hidden = false;
    core.liveSyncVideo.hidden = false;
    core.liveRoleInstructions.hidden = false;
    core.regenerateLiveQrButton.hidden = true;
    core.liveRoleTitle.textContent = "Guest instructions";
    core.liveRoleHelp.textContent = "Connect to the host device's hotspot, then scan the host QR code.";
    setLiveSyncStatus("Scan a host live-sync QR code");
    core.liveSyncMessage.textContent = "Scanning for a host live-sync offer.";
    void startSyncCamera(undefined, core.liveSyncVideo, core.liveCameraSelect, core.liveCameraSelectWrap, true)
        .then(() => liveScanRunner?.())
        .catch((liveError) => {
            resetFailedLiveJoin();
            core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
        });
});
core.disconnectWebRTCButton.addEventListener("click", disconnectLiveSync);
core.regenerateLiveQrButton.addEventListener("click", () => {
    void createLiveHostOffer().catch((liveError) => {
        core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
    });
});
core.syncAttendanceButton.addEventListener("click", () => {
    if (!core.state.accessLevel) return;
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
    void lockSyncOrientation();
    if (liveRole === null) {
        core.liveSyncCanvas.hidden = true;
        core.liveSyncVideo.hidden = true;
        core.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
        core.liveQrPanel.hidden = true;
        core.liveScannerPanel.hidden = true;
    } else {
        const isHost = liveRole === LiveSyncRole.HOST;
        core.liveSyncCanvas.hidden = false;
        core.liveSyncVideo.hidden = false;
        core.liveSyncMessage.textContent = core.liveSyncStatus.textContent;
        core.liveQrPanel.hidden = false;
        core.liveScannerPanel.hidden = false;
        core.liveRoleInstructions.hidden = false;
        core.regenerateLiveQrButton.hidden = !isHost;
        core.liveRoleTitle.textContent = isHost ? "Host instructions" : "Guest instructions";
        core.liveRoleHelp.textContent = isHost
            ? "Connect the guest device to this device's hotspot, then scan this QR code with the guest device."
            : "Keep this scanner open. After the host offer is scanned, show the answer QR code to the host.";
    }
    liveScanRunner = null;
    const BarcodeDetectorConstructor = window.BarcodeDetector;
    const detector = BarcodeDetectorConstructor
        ? new BarcodeDetectorConstructor({ formats: ["qr_code"] })
        : null;
    const scan = async (): Promise<void> => {
        if (!liveScanLoopActive || !syncStream || core.liveSyncVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        let rawValue: string | undefined;
        try {
            rawValue = await detectQrCode(
                core.liveSyncVideo,
                detector,
                core.liveSyncScanCanvas,
                core.liveSyncScanContext,
            );
        } catch (scanError) {
            stopAfterScanError(core.liveSyncVideo, scanError);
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
    liveScanRunner = () => { void scan(); };
    if (liveRole !== null) {
        await startSyncCamera(undefined, core.liveSyncVideo, core.liveCameraSelect, core.liveCameraSelectWrap, true);
        liveScanRunner();
    }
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
    if (liveRole === LiveSyncRole.HOST) {
        markResolvedAttendanceRevisions([...pendingSyncChoices.keys()]);
    }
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
core.setCloseAttendanceSyncCallback(closeAttendanceSync);
