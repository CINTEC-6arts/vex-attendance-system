import * as QRCode from "qrcode";
import jsQR from "jsqr";
import * as core from "./core";
import * as app from "./app";
import { packInspectionStatuses, unpackInspectionStatuses } from "../lib/inspectionSync";
import { createPermissiveLiveSnapshot } from "../lib/liveSyncPayload";
import { decodeLiveSignalPayload, encodeLiveSignalPayload } from "../lib/liveSignal";
import { getLiveSyncDataTier, type LivePeerSyncState } from "../lib/liveSyncState";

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
let liveRole: LiveSyncRole | null = null;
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
    lastReceivedAt: number;
    probeAttempts: number;
    probeTimer: number | null;
};
let clientPeer: RTCPeerConnection | null = null;
let clientChannel: RTCDataChannel | null = null;
const hostPeers = new Map<string, RTCPeerConnection>();
const hostChannels = new Map<string, RTCDataChannel>();
const hostKeepAliveStates = new Map<string, HostKeepAliveState>();
const hostPeerSyncStates = new Map<string, LivePeerSyncState>();
const hostPeerStateAnnouncements = new Map<string, string>();
const acceptedHostAnswers = new Set<string>();
let clientHostSyncState: LivePeerSyncState | null = null;
let clientSyncStateAnnouncement = "";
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
    clientSyncStateAnnouncement = "";
    liveInitialSnapshotPending = false;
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

function disconnectLiveSync(): void {
    stopSyncCamera();
    stopLiveKeepAlive();
    hostKeepAliveStates.forEach((state) => {
        if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    });
    hostKeepAliveStates.clear();
    clientPeer?.close();
    clientPeer = null;
    clientChannel = null;
    hostPeers.forEach((peer) => peer.close());
    hostPeers.clear();
    hostChannels.clear();
    hostPeerSyncStates.clear();
    hostPeerStateAnnouncements.clear();
    acceptedHostAnswers.clear();
    clientHostSyncState = null;
    clientSyncStateAnnouncement = "";
    liveRole = null;
    liveInitialSnapshotPending = false;
    guestAwaitingConflictResolution = false;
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
const liveKeepAlivePrefix = "vex-live:";
const liveHeartbeatMessage = `${liveKeepAlivePrefix}heartbeat`;
const liveProbeMessage = `${liveKeepAlivePrefix}probe`;
const livePongMessage = `${liveKeepAlivePrefix}pong`;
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

async function getLivePeerSyncState(): Promise<LivePeerSyncState> {
    const eventId = core.state.eventId || null;
    const accessLevel = core.state.accessLevel;
    if (!eventId || !accessLevel
        || (accessLevel === "confidential" && !core.state.records.length)
        || (accessLevel === "permissive" && !core.state.teams.length)) {
        return { v: 1, eventId, accessLevel: null, datasetHash: null, inspectionHash: null };
    }
    return {
        v: 1,
        eventId,
        accessLevel,
        datasetHash: accessLevel === "confidential" ? await core.getDatasetHash() : null,
        inspectionHash: await core.getInspectionDatasetHash(),
    };
}

function isLivePeerSyncState(value: unknown): value is LivePeerSyncState {
    if (!value || typeof value !== "object") return false;
    const state = value as Partial<LivePeerSyncState>;
    return state.v === 1
        && (state.eventId === null || typeof state.eventId === "string")
        && (state.accessLevel === null || state.accessLevel === "confidential" || state.accessLevel === "permissive")
        && (state.datasetHash === null || typeof state.datasetHash === "string")
        && (state.inspectionHash === null || typeof state.inspectionHash === "string");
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
        await QRCode.toCanvas(core.liveSyncCanvas, signal, {
            errorCorrectionLevel: "L",
            margin: 2,
            width: 420,
        });
    }
    if (!core.liveSyncDialog.open || !liveScanRunner || (liveScanLoopActive && syncStream !== null)) return;
    await startSyncCamera(undefined, core.liveSyncVideo, core.liveCameraSelect, core.liveCameraSelectWrap, true);
    liveScanRunner();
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

async function compressLiveQrPayload(payload: core.LiveOfferPayload | core.LiveAnswerPayload): Promise<{ prefix: "gzip" | "plain"; value: string }> {
    const CompressionStreamImpl = getCompressionStreamConstructor();
    if (!CompressionStreamImpl) throw new Error("Gzip QR compression is not supported by this browser.");
    const stream = new Blob([encodeLiveSignalPayload(payload)]).stream().pipeThrough(new CompressionStreamImpl("gzip"));
    return { prefix: "gzip", value: bytesToBase64Url(new Uint8Array(await new Response(stream).arrayBuffer())) };
}

async function decompressLiveQrPayload(value: string, compressed: boolean): Promise<core.LiveOfferPayload | core.LiveAnswerPayload> {
    const bytes = base64UrlToBytes(value);
    const DecompressionStreamImpl = getDecompressionStreamConstructor();
    if (!compressed) {
        return JSON.parse(new TextDecoder().decode(bytes)) as core.LiveOfferPayload | core.LiveAnswerPayload;
    }
    if (!DecompressionStreamImpl) throw new Error("Gzip live-sync signals are not supported by this browser.");

    const exactBytes = new Uint8Array(bytes.byteLength);
    exactBytes.set(bytes);
    const stream = new Blob([exactBytes]).stream().pipeThrough(new DecompressionStreamImpl("gzip"));
    const json = await new Response(stream).text();
    return decodeLiveSignalPayload(json);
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
            clientChannel.send(liveHeartbeatMessage);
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

async function createPeerSnapshot(
    localState: LivePeerSyncState,
    remoteState: LivePeerSyncState,
): Promise<string | null> {
    const dataTier = getLiveSyncDataTier(localState, remoteState);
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

async function syncLiveHostPeer(session: string): Promise<void> {
    const channel = hostChannels.get(session);
    if (!channel || channel.readyState !== "open") return;
    const localState = await getLivePeerSyncState();
    const localStateText = JSON.stringify(localState);
    if (hostPeerStateAnnouncements.get(session) !== localStateText) {
        channel.send(liveSyncStatePrefix + localStateText);
        hostPeerStateAnnouncements.set(session, localStateText);
    }
    const remoteState = hostPeerSyncStates.get(session);
    if (!remoteState || core.syncRuntime.liveApplyingSnapshot) return;
    const snapshot = await createPeerSnapshot(localState, remoteState);
    if (snapshot) channel.send(liveSnapshotPrefix + snapshot);
}

async function syncLiveClientPeer(): Promise<void> {
    if (clientChannel?.readyState !== "open") return;
    const localState = await getLivePeerSyncState();
    const localStateText = JSON.stringify(localState);
    if (clientSyncStateAnnouncement !== localStateText) {
        clientChannel.send(liveSyncStatePrefix + localStateText);
        clientSyncStateAnnouncement = localStateText;
    }
    if (!clientHostSyncState || core.syncRuntime.liveApplyingSnapshot) return;
    const snapshot = await createPeerSnapshot(localState, clientHostSyncState);
    if (snapshot) clientChannel.send(liveSnapshotPrefix + snapshot);
}

async function broadcastLiveSnapshot(): Promise<void> {
    if (core.syncRuntime.liveApplyingSnapshot || liveRole === null) return;
    if (liveRole === LiveSyncRole.HOST) {
        await Promise.all([...hostChannels.keys()].map((session) => syncLiveHostPeer(session)));
    } else {
        await syncLiveClientPeer();
    }
}

async function receiveLiveSnapshot(raw: string, remoteState?: LivePeerSyncState): Promise<void> {
    core.syncRuntime.liveApplyingSnapshot = true;
    let snapshotHandled = false;
    try {
        const payload = JSON.parse(raw) as core.ParsedSyncPayload;
        const peerState = remoteState || clientHostSyncState;
        if (!peerState || !payload.e || payload.e !== core.state.eventId) return;
        const localState = await getLivePeerSyncState();
        const dataTier = getLiveSyncDataTier(localState, peerState);
        if (!dataTier || payload.m !== dataTier) return;
        if (payload.m === "permissive" || (liveInitialSnapshotPending && liveRole === LiveSyncRole.HOST)) {
            await applySyncPayload(raw, liveInitialSnapshotPending, true);
        } else {
            await applyLiveSnapshot(raw, true, liveInitialSnapshotPending && liveRole === LiveSyncRole.CLIENT);
        }
        snapshotHandled = true;
    } finally {
        core.syncRuntime.liveApplyingSnapshot = false;
        if (snapshotHandled) liveInitialSnapshotPending = false;
    }
    if (liveRole === LiveSyncRole.HOST) {
        await Promise.all([...hostChannels.keys()].map((session) => syncLiveHostPeer(session)));
    }
}

function configureHostChannel(session: string, channel: RTCDataChannel): void {
    hostChannels.set(session, channel);
    channel.addEventListener("open", () => {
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
        liveInitialSnapshotPending = true;
        startLiveKeepAlive();
        void broadcastLiveSnapshot().catch((syncError) => {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        });
        void createLiveHostOffer().catch((liveError) => {
            core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
        });
    });
    channel.addEventListener("close", () => {
        hostChannels.delete(session);
        hostPeers.delete(session);
        hostPeerSyncStates.delete(session);
        hostPeerStateAnnouncements.delete(session);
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
        if (message.startsWith(liveSyncStatePrefix)) {
            try {
                hostPeerSyncStates.set(session, parseLivePeerSyncState(message));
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
        if (!message.startsWith(liveSnapshotPrefix)) return;
        void receiveLiveSnapshot(message.slice(liveSnapshotPrefix.length), hostPeerSyncStates.get(session)).catch((syncError) => {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        });
    });
}

async function createLiveHostOffer(): Promise<void> {
    liveRole = LiveSyncRole.HOST;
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
    const channel = peer.createDataChannel("attendance");
    configureHostChannel(session, channel);
    hostPeers.set(session, peer);
    peer.addEventListener("connectionstatechange", () => {
        if (peer.connectionState === "failed" || peer.connectionState === "closed") {
            hostPeers.delete(session);
            hostPeerSyncStates.delete(session);
            hostPeerStateAnnouncements.delete(session);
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
        session,
        sdp: peer.localDescription.toJSON(),
    };
    const compressed = await compressLiveQrPayload(payload);
    if (compressed.prefix !== "gzip") throw new Error("Gzip QR compression is required for live sync.");
    const offerSignal = liveOfferCompressedPrefix + compressed.value;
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
}

function isLiveOfferPayload(value: unknown): value is core.LiveOfferPayload {
    if (!value || typeof value !== "object") return false;
    const payload = value as Partial<core.LiveOfferPayload>;
    return payload.t === "webrtc-offer"
        && payload.v === 1
        && typeof payload.session === "string"
        && payload.sdp?.type === "offer"
        && typeof payload.sdp.sdp === "string";
}

function isLiveAnswerPayload(value: unknown): value is core.LiveAnswerPayload {
    if (!value || typeof value !== "object") return false;
    const payload = value as Partial<core.LiveAnswerPayload>;
    return payload.t === "webrtc-answer"
        && payload.v === 1
        && typeof payload.session === "string"
        && payload.sdp?.type === "answer"
        && typeof payload.sdp.sdp === "string";
}

async function joinLiveHostOffer(raw: string, compressed: boolean = false): Promise<void> {
    const value = (compressed
        ? await decompressLiveQrPayload(raw, true)
        : JSON.parse(raw)) as unknown;
    if (!isLiveOfferPayload(value)) {
        throw new Error("This live-sync offer is not valid.");
    }
    const payload = value;
    clientHostSyncState = null;
    clientSyncStateAnnouncement = "";
    liveRole = LiveSyncRole.CLIENT;
    core.liveClientOfferText.value = "";
    core.liveClientAnswerText.value = "";
    core.hostWebRTCButton.disabled = true;
    core.joinWebRTCButton.disabled = true;
    core.disconnectWebRTCButton.disabled = false;
    updateLivePairingPresentation();
    core.regenerateLiveQrButton.hidden = true;
    clientPeer?.close();
    clientPeer = new RTCPeerConnection();
    getLivePeerRole(clientPeer);
    clientPeer.addEventListener("datachannel", (event) => {
        const channel = event.channel;
        clientChannel = channel;
        channel.addEventListener("open", () => {
            if (clientChannel !== channel) return;
            setLiveSyncStatus("Connected to live host", true);
            setLiveSyncIndicator(true, "Connected to live host", 1);
            liveInitialSnapshotPending = true;
            startLiveKeepAlive();
            void broadcastLiveSnapshot().catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
        });
        channel.addEventListener("close", () => {
            if (clientChannel !== channel) return;
            clientChannel = null;
            clientHostSyncState = null;
            clientSyncStateAnnouncement = "";
            liveInitialSnapshotPending = false;
            setLiveSyncStatus("Live sync disconnected");
            setLiveSyncIndicator(false, "Live sync inactive");
            stopLiveKeepAlive();
        });
        channel.addEventListener("message", (messageEvent) => {
            if (clientChannel !== channel) return;
            const message = String(messageEvent.data);
            if (message === liveProbeMessage || message === legacyLivePingMessage) {
                if (channel.readyState === "open") channel.send(livePongMessage);
                return;
            }
            if (message.startsWith(liveKeepAlivePrefix)) return;
            if (message.startsWith(liveSyncStatePrefix)) {
                try {
                    clientHostSyncState = parseLivePeerSyncState(message);
                    void syncLiveClientPeer().catch((syncError) => {
                        core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                    });
                } catch (syncError) {
                    core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
                }
                return;
            }
            if (message.startsWith(liveDeviceCountPrefix)) {
                const count = Number.parseInt(message.slice(liveDeviceCountPrefix.length), 10);
                if (Number.isFinite(count)) {
                    setLiveSyncIndicator(true, `${count} devices connected`, count);
                }
                return;
            }
            if (!message.startsWith(liveSnapshotPrefix)) return;
            void receiveLiveSnapshot(message.slice(liveSnapshotPrefix.length), clientHostSyncState || undefined).catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
        });
    });
    await clientPeer.setRemoteDescription(payload.sdp);
    await clientPeer.setLocalDescription(await clientPeer.createAnswer());
    await waitForIceGathering(clientPeer);
    if (!clientPeer.localDescription) throw new Error("Live sync could not create an answer.");
    const answer: core.LiveAnswerPayload = {
        t: "webrtc-answer",
        v: 1,
        session: payload.session,
        sdp: clientPeer.localDescription.toJSON(),
    };
    const compressedAnswer = await compressLiveQrPayload(answer);
    if (compressedAnswer.prefix !== "gzip") throw new Error("Gzip QR compression is required for live sync.");
    const answerSignal = liveAnswerCompressedPrefix + compressedAnswer.value;
    core.liveClientAnswerText.value = answerSignal;
    updateLivePairingPresentation();
    core.liveSyncMessage.textContent = livePairingMethod === "qr"
        ? "Live-sync answer ready. Let the host scan this QR code."
        : "Live-sync answer ready. Copy it back to the host.";
    showLiveSyncSuccess(livePairingMethod === "qr"
        ? "Host offer scanned successfully. Show this answer QR to the host."
        : "Host offer accepted. Copy this answer to the host.");
    await applyLivePairingMethod();
}

async function acceptLiveHostAnswer(raw: string, compressed: boolean = false): Promise<void> {
    if (liveRole !== LiveSyncRole.HOST) throw new Error("This device is not hosting live sync.");
    const value = (compressed
        ? await decompressLiveQrPayload(raw, true)
        : JSON.parse(raw)) as unknown;
    if (!isLiveAnswerPayload(value)) {
        throw new Error("This live-sync answer is not valid.");
    }
    const payload = value;
    if (acceptedHostAnswers.has(payload.session)) return;
    const peer = hostPeers.get(payload.session);
    if (!peer) throw new Error("This live-sync answer does not match an active host offer.");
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

async function handleManualLiveSignal(raw: string, expectedRole: LiveSyncRole): Promise<void> {
    const signal = raw.trim();
    if (expectedRole === LiveSyncRole.CLIENT) {
        if (signal.startsWith(liveOfferCompressedPrefix)) {
            await joinLiveHostOffer(signal.slice(liveOfferCompressedPrefix.length), true);
            return;
        }
        if (signal.startsWith(liveOfferPrefix)) {
            await joinLiveHostOffer(signal.slice(liveOfferPrefix.length));
            return;
        }
        throw new Error("Paste the host's WebRTC offer.");
    }
    if (signal.startsWith(liveAnswerCompressedPrefix)) {
        await acceptLiveHostAnswer(signal.slice(liveAnswerCompressedPrefix.length), true);
        return;
    }
    if (signal.startsWith(liveAnswerPrefix)) {
        await acceptLiveHostAnswer(signal.slice(liveAnswerPrefix.length));
        return;
    }
    throw new Error("Paste the guest's WebRTC answer.");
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
    ) {
        throw new Error("This live sync snapshot is not valid for the selected event.");
    }
    const sourceDevice = payload.d;
    if (payload.h !== await core.getDatasetHash()) {
        throw new Error("The live sync data.csv fingerprint does not match this device.");
    }
    core.mergeEventNotes(payload.n, "live-sync", sourceDevice);
    core.mergeRemovedStudentIndices(payload.r, "live-sync", sourceDevice);
    applyInspectionStatuses(payload.i, "live-sync", sourceDevice, initialGuest);

    const statuses = decodePackedStatuses(payload.s);
    const overridden: string[] = [];
    let changedCount = 0;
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
        if (initialGuest && local !== incoming) {
            overridden.push(`${record.name}: ${local} -> ${incoming}`);
            changedCount += 1;
            return;
        }
        if (local !== incoming) {
            overridden.push(`${record.name}: ${local} -> ${incoming}`);
            changedCount += 1;
        }
        core.setAttendanceStatus(record, incoming, "live-sync", sourceDevice);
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
    if (payload.h !== expectedHash) {
        throw new Error(payload.m === "permissive"
            ? "The inspection data fingerprint does not match this device."
            : "The data.csv fingerprint does not match this device.");
    }
    if (payload.m === "permissive") {
        const source = live ? "live-sync" : "qr-sync";
        applyInspectionStatuses(payload.i, source, payload.d, liveInitial);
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
core.disconnectWebRTCButton.addEventListener("click", disconnectLiveSync);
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
    void lockSyncOrientation();
    if (liveRole === null) {
        core.liveSyncCanvas.hidden = true;
        core.liveSyncVideo.hidden = true;
        core.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
    } else {
        const isHost = liveRole === LiveSyncRole.HOST;
        core.liveSyncCanvas.hidden = false;
        core.liveSyncVideo.hidden = false;
        core.liveSyncMessage.textContent = core.liveSyncStatus.textContent;
        core.regenerateLiveQrButton.hidden = !isHost;
        core.regenerateLiveQrButton.setAttribute(
            "aria-label",
            livePairingMethod === "qr" ? "Generate new QR code" : "Generate a new offer",
        );
        core.regenerateLiveQrButton.title = livePairingMethod === "qr" ? "Generate new QR code" : "Generate a new offer";
    }
    updateLivePairingPresentation();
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
        if (!liveScanLoopActive || livePairingMethod !== "qr") return;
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
