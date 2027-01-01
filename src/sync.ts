import * as QRCode from "qrcode";
import * as core from "#src/core";
import * as app from "#src/app";
import { BrowserSyncCamera } from "#src/sync/browserCamera";
import { ClientLiveSyncState } from "#src/sync/clientLiveSyncState";
import {
    joinLiveSyncHostOffer,
    type ClientLiveSyncOrchestrationDependencies,
} from "#src/sync/clientLiveSyncOrchestration";
import {
    bindClientLiveSyncChannel,
    type ClientLiveSyncChannelDependencies,
    type ClientLiveSyncMessageDependencies,
} from "#src/sync/clientLiveSyncMessages";
import { HostLiveSyncState, type HostKeepAliveState } from "#src/sync/hostLiveSyncState";
import {
    createHostLiveSyncOffer,
    type HostLiveSyncOrchestrationDependencies,
} from "#src/sync/hostLiveSyncOrchestration";
import {
    bindHostLiveSyncChannel,
    type HostLiveSyncChannelDependencies,
    type HostLiveSyncMessageDependencies,
} from "#src/sync/hostLiveSyncMessages";
import { QrSnapshotScanner } from "#src/sync/qrSnapshotScanner";
import { bindSyncUi } from "#src/sync/uiBindings";
import { createLocalWebRtcSignal } from "#src/sync/webrtcNegotiation";
import {
    bindIncomingWebRtcDataChannel,
    bindWebRtcPeerState,
} from "#src/sync/webrtcTransport";
import { BrowserLiveSessionStore, LiveSyncRole, type PersistedHostPeer } from "#src/sync/liveSessionStore";
import { BrowserLiveRevisionStore } from "#src/sync/liveRevisionStore";
import { unpackInspectionStatuses } from "#lib/inspectionSync";
import {
    applyInspectionStatuses,
    createSyncPayload,
    decodePackedStatuses,
    inspectionStatusCodes,
} from "#src/sync/snapshotData";
import {
    createLiveSyncProof,
    parseLiveAuthMessage as parseLiveAuthMessageJson,
    verifyLiveSyncProof,
    type LiveAuthMessage,
} from "#lib/liveSyncAuth";
import { createPermissiveLiveSnapshot } from "#lib/liveSyncPayload";
import { isRemovedStudentIndices, isSyncDevice, isSyncNotes } from "#lib/syncTypes";
import {
    compareLiveSyncRevisions,
    decodeLiveSyncRevisions,
    encodeLiveSyncRevisions,
    isLiveSyncMetadata,
    type LiveSyncMetadata,
    type LiveSyncRevision,
    type LiveSyncStatusRevisions,
} from "#lib/liveSyncRevision";
import {
    decodeLiveSignalBytes,
    decodeLiveSignalPayload,
    decodeLiveSignalTokenBytes,
    type LiveSignalDescription,
} from "#lib/liveSignal";
import {
    getLiveSyncDataTier,
    parseLivePeerSyncState as parseLivePeerSyncStateJson,
    type LivePeerSyncState,
} from "#lib/liveSyncState";
import { countRecentLiveSyncHeartbeats } from "#lib/liveSyncPresence";
import {
    liveAckPrefix,
    liveAuthChallengePrefix,
    liveAuthResponsePrefix,
    liveDeferredAckPrefix,
    liveDeferredSnapshotPrefix,
    liveDeferredStatusPrefix,
    liveDeviceCountPrefix,
    liveDeviceNamePrefix,
    liveForcePermissiveMessage,
    liveHeartbeatMessage,
    liveKeepAlivePrefix,
    liveProbeMessage,
    liveResyncRequestMessage,
    liveSnapshotPrefix,
    liveSyncStatePrefix,
} from "#lib/liveSyncMessage";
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
} from "#lib/liveSyncDeferred";

const syncCamera = new BrowserSyncCamera();
const liveRevisionStore = new BrowserLiveRevisionStore();
const liveSessionStore = new BrowserLiveSessionStore(core.showErrorPopup);
const hostState = new HostLiveSyncState();
const clientState = new ClientLiveSyncState(liveSessionStore.session?.hostDeviceId || null);
let liveScanRunner: (() => void) | null = null;
let lastScannedPayload = "";
let lastScannedAt = 0;
type LivePairingMethod = "qr" | "manual";
const persistedHostPeers = liveSessionStore.peers;
let liveRole: LiveSyncRole | null = liveSessionStore.session?.role || null;
let livePairingMethod: LivePairingMethod = "qr";
const liveKeepAliveIntervalMs = 30_000;
const liveKeepAliveTimeoutMs = 60_000;
const liveKeepAliveCheckIntervalMs = 5_000;
const liveKeepAliveProbeTimeoutMs = 15_000;
const intentionallyClosedLiveChannels = new WeakSet<RTCDataChannel>();
const deferredKeyWarningEvents = new Set<string>();
let liveSnapshotReceiveQueue: Promise<void> = Promise.resolve();
const discrepancies = new Map<string, { name: string; local: core.AttendanceStatus; incoming: core.AttendanceStatus }>();
const pendingSyncChoices = new Map<string, {
    record: core.RecordEntry;
    incoming: core.AttendanceStatus;
    sourceDevice: core.SyncDevice | null;
}>();
const hostMessageDependencies: HostLiveSyncMessageDependencies = {
    state: hostState,
    persistedPeers: persistedHostPeers,
    getSyncAccess: () => ({
        eventId: core.state.eventId,
        accessLevel: core.state.accessLevel,
        proofRequired: core.state.liveSyncProofRequired,
    }),
    handleAuthMessage: handleHostAuthMessage,
    syncPeer: syncLiveHostPeer,
    parsePeerSyncState: parseLivePeerSyncState,
    rememberPeer: (deviceId, deviceName) => rememberHostPeer(deviceId, deviceName),
    persistSession: persistLiveSession,
    renderPeers: renderLiveHostPeers,
    sendDeviceName: sendHostDeviceName,
    describePeer: (deviceId, deviceName) => describeLivePeer("Client", deviceId, deviceName),
    showNotice: showLiveSyncNotice,
    recordKeepAlive: recordHostKeepAlive,
    showError: (error) => core.showErrorPopup(error instanceof Error ? error.message : String(error)),
    countDeferredSnapshots: (eventId) => countDeferredLiveSyncSnapshots("inbox", eventId),
    broadcastDeferredQueueStatus,
    handleDeferredSnapshot: handleDeferredSnapshotMessage,
    queueSnapshot: (payload, remoteState, isCurrent, session, channel) =>
        queueLiveSnapshot(payload, remoteState, isCurrent, session, channel),
};
const clientMessageDependencies: ClientLiveSyncMessageDependencies = {
    state: clientState,
    handleAuthMessage: handleClientAuthMessage,
    syncPeer: syncLiveClientPeer,
    sendDeviceName: sendClientDeviceName,
    applyRemotePermissiveDowngrade: () => app.applyRemotePermissiveDowngrade(),
    persistSession: persistLiveSession,
    setStatus: setLiveSyncStatus,
    setIndicator: setLiveSyncIndicator,
    showNotice: showLiveSyncNotice,
    describeHost: (deviceId, deviceName) =>
        describeLivePeer("Host", deviceId, deviceName || undefined),
    parsePeerSyncState: parseLivePeerSyncState,
    resendDeferredSnapshots,
    handleDeferredSnapshotAck,
    handleDeferredQueueStatus,
    showError: (error) => core.showErrorPopup(error instanceof Error ? error.message : String(error)),
    queueSnapshot: (payload, remoteState, isCurrent, channel) =>
        queueLiveSnapshot(payload, remoteState, isCurrent, undefined, channel),
};
const hostChannelDependencies: HostLiveSyncChannelDependencies = {
    state: hostState,
    messageDependencies: hostMessageDependencies,
    getOpenChannelCount: getOpenHostChannelCount,
    setStatus: setLiveSyncStatus,
    broadcastDeviceCount: broadcastLiveDeviceCount,
    startKeepAlive: startLiveKeepAlive,
    stopKeepAlive: stopLiveKeepAlive,
    broadcastSnapshot: broadcastLiveSnapshot,
    createOffer: createLiveHostOffer,
    clearKeepAliveState: clearHostKeepAliveState,
    renderPeers: renderLiveHostPeers,
    isIntentionallyClosed: (channel) => intentionallyClosedLiveChannels.has(channel),
    describeClient: (deviceId, deviceName) => describeLivePeer("Client", deviceId, deviceName),
    showNotice: showLiveSyncNotice,
    showError: (error) => core.showErrorPopup(error instanceof Error ? error.message : String(error)),
};
const clientChannelDependencies: ClientLiveSyncChannelDependencies = {
    state: clientState,
    messageDependencies: clientMessageDependencies,
    setStatus: setLiveSyncStatus,
    setIndicator: setLiveSyncIndicator,
    startKeepAlive: startLiveKeepAlive,
    stopKeepAlive: stopLiveKeepAlive,
    broadcastSnapshot: broadcastLiveSnapshot,
    isIntentionallyClosed: (channel) => intentionallyClosedLiveChannels.has(channel),
    describeHost: (deviceId, deviceName) => describeLivePeer("Host", deviceId, deviceName),
    showNotice: showLiveSyncNotice,
    showError: (error) => core.showErrorPopup(error instanceof Error ? error.message : String(error)),
};
const hostOrchestrationDependencies: HostLiveSyncOrchestrationDependencies = {
    state: hostState,
    setRole: (role) => { liveRole = role; },
    resetClientIdentity: () => { clientState.hostDeviceId = null; },
    persistSession: persistLiveSession,
    setIndicator: setLiveSyncIndicator,
    prepareOfferUi: () => {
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
        core.regenerateLiveQrButton.title = livePairingMethod === "qr"
            ? "Generate new QR code"
            : "Generate a new offer";
    },
    createPeer: () => new RTCPeerConnection(),
    bindPeerState: bindWebRtcPeerState,
    handlePeerState: handleLivePeerConnectionState,
    bindChannel: configureHostChannel,
    createOffer: (peer) => createLocalWebRtcSignal(peer, "offer"),
    setOfferSignal: (signal) => { core.liveHostOfferText.value = signal; },
    updatePairingPresentation: updateLivePairingPresentation,
    getOpenChannelCount: getOpenHostChannelCount,
    getPairingMethod: () => livePairingMethod,
    showOfferReady: (connectedDevices, method) => {
        core.liveSyncMessage.textContent = connectedDevices
            ? `${connectedDevices} device${connectedDevices === 1 ? "" : "s"} connected. ${method === "qr" ? "Let another device scan this offer." : "Share this offer with another device."
            }`
            : method === "qr"
                ? "Let a device scan this live-sync offer."
                : "Copy this offer to the guest device.";
    },
    setStatus: setLiveSyncStatus,
    applyPairingMethod: applyLivePairingMethod,
    clearKeepAliveState: clearHostKeepAliveState,
    stopKeepAlive: stopLiveKeepAlive,
};
const clientOrchestrationDependencies: ClientLiveSyncOrchestrationDependencies = {
    state: clientState,
    setRole: (role) => { liveRole = role; },
    persistSession: persistLiveSession,
    prepareJoinUi: () => {
        core.liveClientOfferText.value = "";
        core.liveClientAnswerText.value = "";
        core.hostWebRTCButton.disabled = true;
        core.joinWebRTCButton.disabled = true;
        core.disconnectWebRTCButton.disabled = false;
        updateLivePairingPresentation();
        core.regenerateLiveQrButton.hidden = true;
    },
    updatePairingPresentation: updateLivePairingPresentation,
    createPeer: () => new RTCPeerConnection(),
    bindPeerState: bindWebRtcPeerState,
    handlePeerState: handleLivePeerConnectionState,
    bindIncomingChannel: bindIncomingWebRtcDataChannel,
    bindClientChannel: (channel) => bindClientLiveSyncChannel(channel, clientChannelDependencies),
    getCurrentChannel: getCurrentClientChannel,
    getPairingMethod: () => livePairingMethod,
    setAnswerSignal: (signal) => { core.liveClientAnswerText.value = signal; },
    setAnswerReadyMessage: (method) => {
        core.liveSyncMessage.textContent = method === "qr"
            ? "Live-sync answer ready. Let the host scan this QR code."
            : "Live-sync answer ready. Copy it back to the host.";
    },
    showNotice: (message) => showLiveSyncNotice(message),
    applyPairingMethod: applyLivePairingMethod,
    clearFailedAnswer: () => {
        core.liveClientAnswerText.value = "";
        core.liveSyncMessage.textContent = "The offer could not be applied. Scan or paste a fresh host offer.";
    },
};

function requireConfidentialAccess(): void {
    if (core.state.accessLevel !== "confidential") {
        throw new Error("Attendance sync is only available with confidential access.");
    }
}

function stopSyncCamera(): void {
    syncCamera.stop();
    core.syncVideo.srcObject = null;
    core.liveSyncVideo.srcObject = null;
}

function resetFailedLiveJoin(): void {
    if (liveRole !== LiveSyncRole.CLIENT || clientState.peer) return;
    liveRole = null;
    clientState.hostSyncState = null;
    setDeferredSyncStatus("");
    clientState.hostDeviceName = null;
    clientState.hostIdentityAnnounced = false;
    clientState.deviceNameSent = false;
    clientState.syncStateAnnouncement = "";
    clientState.authenticatedEvent = null;
    clientState.authChallenge = null;
    clientState.hostDeviceId = null;
    clientState.initialSnapshotPending = false;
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
    await syncCamera.lockOrientation();
}

function unlockSyncOrientation(): void {
    syncCamera.unlockOrientation();
}

async function startSyncCamera(
    deviceId?: string,
    video: HTMLVideoElement = core.syncVideo,
    select: HTMLSelectElement = core.cameraSelect,
    selectWrap: HTMLElement = core.cameraSelectWrap,
    live: boolean = false,
): Promise<void> {
    stopSyncCamera();
    await syncCamera.start({
        deviceId,
        video,
        select,
        selectWrap,
        live,
        canContinue: () => !live || (core.liveSyncDialog.open && livePairingMethod === "qr"),
        onCameraFailure: () => {
            stopSyncCamera();
            resetFailedLiveJoin();
        },
        onCameraEnded: () => {
            stopSyncCamera();
            resetFailedLiveJoin();
            core.showErrorPopup("The selected video source stopped. Choose another camera to continue.");
        },
    });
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
    hostState.keepAliveStates.forEach((state) => {
        if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    });
    hostState.keepAliveStates.clear();
    hostState.lastBroadcastDeviceCount = null;
    hostState.lastResponsiveSessions.clear();
    clientState.deviceCount = 0;
    if (clientState.channel) closeLiveChannelIntentionally(clientState.channel);
    hostState.channels.forEach(closeLiveChannelIntentionally);
    clientState.peer?.close();
    clientState.peer = null;
    clientState.channel = null;
    hostState.peers.forEach((peer) => peer.close());
    hostState.peers.clear();
    hostState.channels.clear();
    hostState.peerSyncStates.clear();
    hostState.peerStateAnnouncements.clear();
    hostState.peerDeviceIds.clear();
    hostState.peerNamesAnnounced.clear();
    hostState.peerForcedPermissive.clear();
    hostState.forcedPermissiveAcknowledged.clear();
    hostState.peerAuthenticatedEvents.clear();
    hostState.authChallenges.clear();
    hostState.initialSnapshotPending.clear();
    persistedHostPeers.clear();
    hostState.pendingOfferSession = null;
    clientState.hostSyncState = null;
    clientState.hostDeviceName = null;
    clientState.hostIdentityAnnounced = false;
    clientState.deviceNameSent = false;
    clientState.syncStateAnnouncement = "";
    clientState.authenticatedEvent = null;
    clientState.authChallenge = null;
    clientState.sendSequence = 0;
    clientState.receiveSequence = 0;
    clientState.acknowledgedSequence = 0;
    clientState.hostDeviceId = null;
    liveRole = null;
    clientState.initialSnapshotPending = false;
    clientState.awaitingConflictResolution = false;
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
    liveSessionStore.clear();
    updateLivePairingPresentation();
}

function backToSyncMethods(fromSnapshot: boolean): void {
    stopSyncCamera();
    unlockSyncOrientation();
    if (fromSnapshot) core.syncDialog.close();
    else core.liveSyncDialog.close();
    core.syncMethodDialog.showModal();
}

function getSnapshotRevisions(payload: core.ParsedSyncPayload): LiveSyncStatusRevisions {
    if ((payload.m !== "permissive" && payload.m !== "confidential")
        || !isLiveSyncMetadata(payload.live, getLiveRevisionLengths(payload.m))) {
        throw new Error("The live sync snapshot does not contain valid revisions.");
    }
    return decodeLiveSyncRevisions(payload.live.revisions, {
        attendance: payload.m === "confidential" ? core.state.records.length : 0,
        inspection: core.getEventInspectionTeams().length,
        removedStudents: payload.m === "confidential" ? core.state.records.length : 0,
    });
}

function getLiveRevisionLengths(accessLevel: core.AccessLevel): {
    attendance: number;
    inspection: number;
    removedStudents: number;
} {
    const confidential = accessLevel === "confidential";
    return {
        attendance: confidential ? core.state.records.length : 0,
        inspection: core.getEventInspectionTeams().length,
        removedStudents: confidential ? core.state.records.length : 0,
    };
}

function applyRevisionAwareInspectionStatuses(
    value: string | undefined,
    incomingRevisions: LiveSyncRevision[],
    preserveNotInspected: boolean,
    sourceDevice: core.SyncDevice,
): void {
    if (value === undefined) return;
    liveRevisionStore.synchronize();
    const teams = core.getEventInspectionTeams();
    const statusCodes = unpackInspectionStatuses(value, teams.length);
    let changed = false;
    teams.forEach((team, index) => {
        const status = inspectionStatusCodes[statusCodes[index]];
        const incomingRevision = incomingRevisions[index];
        if (!status || !incomingRevision) {
            throw new Error("This live sync contains invalid inspection revisions.");
        }
        if (compareLiveSyncRevisions(incomingRevision, liveRevisionStore.getRevision("inspection", index)) <= 0) return;
        if (!(preserveNotInspected && status === core.InspectionStatus.NOT_INSPECTED)
            && core.getTeamInspectionStatus(team.teamCode, team.division) !== status) {
            core.setInspectionStatus(team.teamCode, team.division, status, "live-sync", sourceDevice);
            changed = true;
        }
        liveRevisionStore.acceptIncomingRevision("inspection", index, incomingRevision);
    });
    if (changed) core.saveInspection();
}

function applyRevisionAwareRemovedStudents(
    removedIndices: number[],
    incomingRevisions: LiveSyncRevision[],
    sourceDevice: core.SyncDevice,
): void {
    liveRevisionStore.synchronize();
    const removed = new Set(core.getRemovedStudentIndices());
    const incomingRemoved = new Set(removedIndices);
    core.state.records.forEach((record, index) => {
        const incomingRevision = incomingRevisions[index];
        if (!incomingRevision) throw new Error("This live sync contains invalid student revisions.");
        if (compareLiveSyncRevisions(incomingRevision, liveRevisionStore.getRevision("removedStudents", index)) <= 0) return;
        if (incomingRemoved.has(index)) removed.add(index);
        else removed.delete(index);
        liveRevisionStore.acceptIncomingRevision("removedStudents", index, incomingRevision);
    });
    core.mergeRemovedStudentIndices([...removed], "live-sync", sourceDevice);
}

async function refreshSyncQr(): Promise<void> {
    const payload = await createSyncPayload(liveRole === LiveSyncRole.HOST ? "hub" : "device");
    await QRCode.toCanvas(core.syncCanvas, payload, { errorCorrectionLevel: "M", margin: 2, width: 320 });
}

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

function parseLivePeerSyncState(message: string): LivePeerSyncState {
    return parseLivePeerSyncStateJson(message.slice(liveSyncStatePrefix.length));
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
    if (!core.liveSyncDialog.open || !liveScanRunner
        || (syncCamera.isScanning(true) && syncCamera.mediaStream !== null)) return;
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
        const hostCount = clientState.deferredHostCounts.get(eventId) || 0;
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
    hostState.channels.forEach((channel, session) => {
        if (channel.readyState !== "open"
            || hostState.peerSyncStates.get(session)?.eventId !== eventId) return;
        channel.send(message);
    });
}

function getOpenHostChannelCount(): number {
    return [...hostState.channels.values()].filter((channel) => channel.readyState === "open").length;
}

function getCurrentClientChannel(): RTCDataChannel | null {
    return clientState.channel;
}

function sendClientDeviceName(channel: RTCDataChannel, allowUpdate: boolean = false): void {
    if (channel !== clientState.channel || channel.readyState !== "open"
        || (clientState.deviceNameSent && !allowUpdate)) return;
    try {
        channel.send(liveDeviceNamePrefix + core.state.deviceName);
        clientState.deviceNameSent = true;
    } catch (nameError) {
        core.showErrorPopup(nameError instanceof Error ? nameError.message : String(nameError));
    }
}

function sendHostDeviceName(session: string, channel: RTCDataChannel): void {
    if (hostState.channels.get(session) !== channel || channel.readyState !== "open") return;
    try {
        channel.send(liveDeviceNamePrefix + core.state.deviceName);
    } catch (nameError) {
        core.showErrorPopup(nameError instanceof Error ? nameError.message : String(nameError));
    }
}

function persistLiveSession(): void {
    liveSessionStore.persist(liveRole, clientState.hostDeviceId);
}

function rememberHostPeer(deviceId: string, deviceName?: string): PersistedHostPeer {
    const peer = liveSessionStore.rememberPeer(deviceId, deviceName);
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

function renderLiveHostPeers(): void {
    core.liveHostPeerPanel.hidden = liveRole !== LiveSyncRole.HOST;
    core.liveHostPeerList.replaceChildren();
    if (liveRole !== LiveSyncRole.HOST) return;

    const peers = new Map(persistedHostPeers);
    hostState.peerDeviceIds.forEach((deviceId) => {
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
        const session = [...hostState.peerDeviceIds.entries()]
            .find(([, activeDeviceId]) => activeDeviceId === deviceId)?.[0];
        const channel = session ? hostState.channels.get(session) : null;
        const connected = channel?.readyState === "open";
        const keepAlive = session ? hostState.keepAliveStates.get(session) : null;
        const responsive = connected
            && keepAlive?.lastReceivedAt !== null
            && keepAlive?.lastReceivedAt !== undefined
            && Date.now() - keepAlive.lastReceivedAt < liveKeepAliveTimeoutMs;
        const syncState = session ? hostState.peerSyncStates.get(session) : null;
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
    const channel = hostState.channels.get(session);
    if (!channel || channel.readyState !== "open") return;
    const deviceId = hostState.peerDeviceIds.get(session) || "unknown";
    const confirmed = await core.confirmPopup(
        `Disconnect ${describeLivePeer("Client", deviceId, persistedHostPeers.get(deviceId)?.deviceName)}? It can reconnect after a fresh pairing.`,
        { title: "Kick client?", confirmLabel: "Kick" },
    );
    if (!confirmed) return;
    hostState.peers.get(session)?.close();
    channel.close();
}

function downgradeLiveHostPeer(session: string): void {
    const channel = hostState.channels.get(session);
    const deviceId = hostState.peerDeviceIds.get(session);
    if (!channel || channel.readyState !== "open" || !deviceId) return;
    const peer = rememberHostPeer(deviceId);
    peer.forcedPermissive = true;
    persistedHostPeers.set(deviceId, peer);
    persistLiveSession();
    hostState.peerForcedPermissive.set(session, true);
    hostState.forcedPermissiveAcknowledged.delete(session);
    hostState.peerAuthenticatedEvents.delete(session);
    hostState.authChallenges.delete(session);
    channel.send(liveForcePermissiveMessage);
    renderLiveHostPeers();
}

function getHeartbeatConnectedClientCount(now: number = Date.now()): number {
    const heartbeats = [...hostState.keepAliveStates.entries()]
        .filter(([session]) => hostState.channels.get(session)?.readyState === "open")
        .map(([, state]) => state.lastReceivedAt);
    return countRecentLiveSyncHeartbeats(heartbeats, now, liveKeepAliveTimeoutMs);
}

function broadcastLiveDeviceCount(force: boolean = false): void {
    if (liveRole !== LiveSyncRole.HOST) return;
    const now = Date.now();
    const connectedClientCount = getHeartbeatConnectedClientCount(now);
    const openHeartbeatStates = [...hostState.keepAliveStates.entries()]
        .filter(([session]) => hostState.channels.get(session)?.readyState === "open");
    const responsiveSessions = new Set(openHeartbeatStates
        .filter(([, state]) => countRecentLiveSyncHeartbeats(
            [state.lastReceivedAt],
            now,
            liveKeepAliveTimeoutMs,
        ) === 1)
        .map(([session]) => session));
    const presenceChanged = responsiveSessions.size !== hostState.lastResponsiveSessions.size
        || [...responsiveSessions].some((session) => !hostState.lastResponsiveSessions.has(session));
    if (presenceChanged) {
        hostState.lastResponsiveSessions = responsiveSessions;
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
    if (!force && hostState.lastBroadcastDeviceCount === count) return;
    hostState.lastBroadcastDeviceCount = count;
    hostState.channels.forEach((channel) => {
        if (channel.readyState === "open") channel.send(liveDeviceCountPrefix + count);
    });
}

function clearHostKeepAliveState(session: string): void {
    const state = hostState.keepAliveStates.get(session);
    if (!state) return;
    if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    hostState.keepAliveStates.delete(session);
}

function recordHostKeepAlive(session: string): void {
    const state = hostState.keepAliveStates.get(session);
    if (!state) return;
    state.lastReceivedAt = Date.now();
    state.probeAttempts = 0;
    if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
    state.probeTimer = null;
    broadcastLiveDeviceCount();
}

function sendHostKeepAliveProbe(session: string, state: HostKeepAliveState): void {
    const channel = hostState.channels.get(session);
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
        hostState.peers.get(session)?.close();
        channel.close();
    }, liveKeepAliveProbeTimeoutMs);
}

function startLiveKeepAlive(): void {
    if (liveRole === LiveSyncRole.HOST) {
        if (hostState.keepAliveTimer !== null) return;
        hostState.keepAliveTimer = window.setInterval(() => {
            const now = Date.now();
            hostState.keepAliveStates.forEach((state, session) => {
                const lastActivityAt = state.lastReceivedAt ?? state.connectedAt;
                if (state.probeTimer !== null || now - lastActivityAt < liveKeepAliveTimeoutMs) return;
                sendHostKeepAliveProbe(session, state);
            });
            broadcastLiveDeviceCount();
        }, liveKeepAliveCheckIntervalMs);
    } else {
        if (clientState.heartbeatTimer !== null) return;
        clientState.heartbeatTimer = window.setInterval(() => {
            if (clientState.channel?.readyState !== "open") return;
            clientState.channel.send(liveHeartbeatMessage);
            void resendDeferredSnapshots(clientState.channel).catch((syncError) => {
                core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
            });
        }, liveKeepAliveIntervalMs);
    }
}

function stopLiveKeepAlive(): void {
    if (clientState.heartbeatTimer !== null) {
        window.clearInterval(clientState.heartbeatTimer);
        clientState.heartbeatTimer = null;
    }
    if (hostState.keepAliveTimer !== null) {
        window.clearInterval(hostState.keepAliveTimer);
        hostState.keepAliveTimer = null;
    }
}

function handleLivePeerConnectionState(peer: RTCPeerConnection): void {
    if (peer.connectionState === "connected") {
        const message = liveRole === LiveSyncRole.HOST ? "Live host connected" : "Connected to live host";
        setLiveSyncStatus(message, true);
        if (liveRole === LiveSyncRole.HOST) {
            broadcastLiveDeviceCount(true);
        } else {
            const count = clientState.deviceCount || 1;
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
    const snapshot = JSON.parse(await createSyncPayload(
        liveRole === LiveSyncRole.HOST ? "hub" : "device",
    )) as core.SyncPayload;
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
    liveRevisionStore.synchronize();
    const snapshot = JSON.parse(raw) as core.SyncPayload;
    const revisions: LiveSyncStatusRevisions = snapshot.m === "permissive"
        ? {
            attendance: [],
            inspection: liveRevisionStore.statusRevisions.inspection,
            removedStudents: [],
        }
        : {
            attendance: liveRevisionStore.statusRevisions.attendance,
            inspection: liveRevisionStore.statusRevisions.inspection,
            removedStudents: liveRevisionStore.statusRevisions.removedStudents,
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
    const snapshot = await createSyncPayload(
        liveRole === LiveSyncRole.HOST ? "hub" : "device",
    );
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
    if (channel !== clientState.channel
        || channel.readyState !== "open"
        || core.state.eventId !== localState.eventId
        || core.state.accessLevel !== "confidential"
        || core.state.liveSyncDeferredKey !== key
        || clientState.hostSyncState !== remoteState) return;
    channel.send(liveDeferredSnapshotPrefix + JSON.stringify(envelope));
    await refreshDeferredSyncStatus(localState.eventId);
}

async function resendDeferredSnapshots(channel: RTCDataChannel): Promise<void> {
    const remoteState = clientState.hostSyncState;
    if (!remoteState || channel !== clientState.channel || channel.readyState !== "open") return;
    const eventIds = new Set(core.events.map((event) => event.id));
    if (core.state.eventId) eventIds.add(core.state.eventId);
    for (const eventId of eventIds) {
        const envelopes = await listDeferredLiveSyncSnapshots(
            "outbox",
            eventId,
            remoteState.deviceId,
        );
        for (const envelope of envelopes) {
            if (channel !== clientState.channel || channel.readyState !== "open") return;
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
    const remoteState = hostState.peerSyncStates.get(session);
    if (!remoteState
        || channel !== hostState.channels.get(session)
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
    const remoteState = clientState.hostSyncState;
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
    if (clientState.hostSyncState?.eventId !== status.eventId) return;
    clientState.deferredHostCounts.set(status.eventId, status.pendingCount as number);
    await refreshDeferredSyncStatus(status.eventId);
}

function parseLiveAuthMessage(raw: string, prefix: string): LiveAuthMessage {
    return parseLiveAuthMessageJson(raw.slice(prefix.length));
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
    const channel = clientState.channel;
    const remoteState = clientState.hostSyncState;
    const sessionId = remoteState?.sessionId;
    const eventId = remoteState?.eventId;
    if (!channel || channel.readyState !== "open" || !sessionId || !eventId
        || core.state.accessLevel !== "confidential" || !core.state.liveSyncProofKey
        || !remoteState?.proofRequired || !core.state.liveSyncProofRequired
        || clientState.authenticatedEvent === eventId) return;
    if (clientState.authChallenge?.eventId === eventId && clientState.authChallenge.sessionId === sessionId) return;
    const challenge = createLiveAuthChallenge(eventId, sessionId);
    clientState.authChallenge = challenge;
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
    const channel = hostState.channels.get(session);
    if (!channel || channel.readyState !== "open") return;
    const localState = await getLivePeerSyncState();
    const localStateText = JSON.stringify({ ...localState, sessionId: session });
    if (hostState.peerStateAnnouncements.get(session) !== localStateText) {
        channel.send(liveSyncStatePrefix + localStateText);
        hostState.peerStateAnnouncements.set(session, localStateText);
    }
    const remoteState = hostState.peerSyncStates.get(session);
    if (!remoteState || core.syncRuntime.liveApplyingSnapshot) return;
    const requiresProof = livePeerRequiresProof(localState, remoteState);
    if (requiresProof && localState.proofRequired && remoteState.proofRequired) {
        if (hostState.peerAuthenticatedEvents.get(session) !== localState.eventId) {
            const existing = hostState.authChallenges.get(session);
            const challenge = existing?.eventId === localState.eventId
                ? existing
                : createLiveAuthChallenge(localState.eventId!, session);
            hostState.authChallenges.set(session, challenge);
            channel.send(liveAuthChallengePrefix + JSON.stringify(challenge));
        }
    }
    const isAuthenticated = !requiresProof
        || (!localState.proofRequired && !remoteState.proofRequired)
        || hostState.peerAuthenticatedEvents.get(session) === localState.eventId;
    const snapshot = await createPeerSnapshot(
        localState,
        remoteState,
        hostState.peerForcedPermissive.get(session) === true || (requiresProof && !isAuthenticated),
    );
    if (snapshot) {
        if (hostState.channels.get(session) !== channel
            || core.state.eventId !== localState.eventId
            || core.state.accessLevel !== localState.accessLevel) return;
        const snapshotTier = (JSON.parse(snapshot) as core.SyncPayload).m;
        if ((hostState.peerForcedPermissive.get(session) === true
            || (requiresProof && hostState.peerAuthenticatedEvents.get(session) !== localState.eventId))
            && snapshotTier !== "permissive") return;
        const sequence = (hostState.sendSequences.get(session) || 0) + 1;
        channel.send(liveSnapshotPrefix + addLiveSnapshotMetadata(snapshot, sequence));
        hostState.sendSequences.set(session, sequence);
    }
}

function syncLiveClientPeer(): Promise<void> {
    const currentSync = clientState.syncQueue.then(syncLiveClientPeerOnce);
    clientState.syncQueue = currentSync.catch(() => { });
    return currentSync;
}

async function syncLiveClientPeerOnce(): Promise<void> {
    const channel = clientState.channel;
    if (channel?.readyState !== "open") return;
    const remoteState = clientState.hostSyncState;
    const localState = await getLivePeerSyncState();
    const localStateText = JSON.stringify(localState);
    if (clientState.syncStateAnnouncement !== localStateText) {
        channel.send(liveSyncStatePrefix + localStateText);
        clientState.syncStateAnnouncement = localStateText;
    }
    if (!remoteState || core.syncRuntime.liveApplyingSnapshot) return;
    await sendClientAuthChallenge();
    const requiresProof = livePeerRequiresProof(localState, remoteState);
    const isAuthenticated = !requiresProof
        || (!localState.proofRequired && !remoteState.proofRequired)
        || clientState.authenticatedEvent === localState.eventId;
    const snapshot = await createPeerSnapshot(localState, remoteState, requiresProof && !isAuthenticated);
    if (snapshot) {
        if (clientState.channel !== channel
            || core.state.eventId !== localState.eventId
            || core.state.accessLevel !== localState.accessLevel) return;
        const snapshotTier = (JSON.parse(snapshot) as core.SyncPayload).m;
        if (requiresProof && clientState.authenticatedEvent !== localState.eventId
            && snapshotTier !== "permissive") return;
        const sequence = clientState.sendSequence + 1;
        await createAndSendDeferredSnapshot(channel, localState, remoteState, sequence);
        if (clientState.channel !== channel
            || channel.readyState !== "open"
            || core.state.eventId !== localState.eventId
            || core.state.accessLevel !== localState.accessLevel
            || clientState.hostSyncState !== remoteState) return;
        channel.send(liveSnapshotPrefix + addLiveSnapshotMetadata(snapshot, sequence));
        clientState.sendSequence = sequence;
    }
    if (clientState.sendSequence === 0) sendClientDeviceName(channel);
}

async function handleHostAuthMessage(session: string, channel: RTCDataChannel, message: string): Promise<boolean> {
    if (message.startsWith(liveAuthChallengePrefix)) {
        const challenge = parseLiveAuthMessage(message, liveAuthChallengePrefix);
        if (challenge.sessionId !== session) return true;
        await answerLiveAuthChallenge(
            channel,
            challenge,
            () => hostState.channels.get(session) === channel,
        );
        return true;
    }
    if (!message.startsWith(liveAuthResponsePrefix)) return false;
    const response = parseLiveAuthMessage(message, liveAuthResponsePrefix);
    const expected = hostState.authChallenges.get(session);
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
    if (!valid || hostState.channels.get(session) !== channel
        || hostState.authChallenges.get(session) !== expected) return true;
    hostState.authChallenges.delete(session);
    hostState.peerAuthenticatedEvents.set(session, response.eventId);
    const deviceId = hostState.peerDeviceIds.get(session);
    if (deviceId) {
        const peer = rememberHostPeer(deviceId);
        if (peer.forcedPermissive) {
            peer.forcedPermissive = false;
            persistedHostPeers.set(deviceId, peer);
            hostState.peerForcedPermissive.set(session, false);
            hostState.forcedPermissiveAcknowledged.delete(session);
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
        if (clientState.channel !== channel || !clientState.hostSyncState
            || challenge.eventId !== clientState.hostSyncState.eventId
            || challenge.sessionId !== clientState.hostSyncState.sessionId) return true;
        await answerLiveAuthChallenge(channel, challenge, () => clientState.channel === channel);
        await sendClientAuthChallenge();
        return true;
    }
    if (!message.startsWith(liveAuthResponsePrefix)) return false;
    const response = parseLiveAuthMessage(message, liveAuthResponsePrefix);
    const expected = clientState.authChallenge;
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
    if (!valid || clientState.channel !== channel || clientState.authChallenge !== expected) return true;
    clientState.authChallenge = null;
    clientState.authenticatedEvent = response.eventId;
    await syncLiveClientPeer();
    return true;
}

async function broadcastLiveSnapshot(): Promise<void> {
    if (core.syncRuntime.liveApplyingSnapshot || liveRole === null) return;
    if (liveRole === LiveSyncRole.HOST) {
        await Promise.all([...hostState.channels.keys()].map((session) => syncLiveHostPeer(session)));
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
        ? hostState.initialSnapshotPending.has(hostSession)
        : clientState.initialSnapshotPending;
    try {
        const payload = JSON.parse(raw) as core.ParsedSyncPayload;
        const peerState = remoteState || clientState.hostSyncState;
        if (!peerState || !payload.e || payload.e !== core.state.eventId) return;
        if ((payload.m !== "permissive" && payload.m !== "confidential")
            || !isLiveSyncMetadata(payload.live, getLiveRevisionLengths(payload.m))) {
            throw new Error("The connected device sent invalid live-sync revisions.");
        }
        const sequence = payload.live.sequence;
        receivedSequence = sequence;
        const lastSequence = hostSession
            ? hostState.receiveSequences.get(hostSession) || 0
            : clientState.receiveSequence;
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
            if (hostState.peerForcedPermissive.get(hostSession)) return;
            if (livePeerRequiresProof(localState, peerState)
                && hostState.peerAuthenticatedEvents.get(hostSession) !== localState.eventId) return;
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
                hostState.initialSnapshotPending.delete(hostSession);
                if (receivedSequence !== null) hostState.receiveSequences.set(hostSession, receivedSequence);
            } else {
                clientState.initialSnapshotPending = false;
                if (receivedSequence !== null) clientState.receiveSequence = receivedSequence;
            }
        }
    }
    if (liveRole === LiveSyncRole.HOST) {
        await Promise.all([...hostState.channels.keys()].map((session) => syncLiveHostPeer(session)));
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
                    || !isLiveSyncMetadata(payload.live, getLiveRevisionLengths("confidential"))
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
                    `A queued confidential update could not be reconciled and remains encrypted: ${syncError instanceof Error ? syncError.message : String(syncError)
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
    bindHostLiveSyncChannel(session, channel, hostChannelDependencies);
}

async function createLiveHostOffer(): Promise<void> {
    await createHostLiveSyncOffer(hostOrchestrationDependencies);
}

async function joinLiveHostOffer(payload: LiveSignalDescription): Promise<void> {
    await joinLiveSyncHostOffer(payload, clientOrchestrationDependencies);
}

async function acceptLiveHostAnswer(payload: LiveSignalDescription): Promise<void> {
    if (liveRole !== LiveSyncRole.HOST) throw new Error("This device is not hosting live sync.");
    if (payload.type !== "answer") throw new Error("Paste or scan a guest answer.");
    const session = hostState.pendingOfferSession;
    if (!session) throw new Error("Create an offer before applying its answer.");
    const peer = hostState.peers.get(session);
    if (!peer) throw new Error("The current WebRTC offer is no longer active. Generate a new offer.");
    await peer.setRemoteDescription({ type: payload.type, sdp: payload.sdp });
    hostState.pendingOfferSession = null;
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
            `Could not copy the ${signalName}. The text is selected so you can copy it manually. ${copyError instanceof Error ? copyError.message : String(copyError)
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
        || !isRemovedStudentIndices(payload.r, core.state.records.length)
        || !isSyncDevice(payload.d)
        || !isSyncNotes(payload.n)
    ) {
        throw new Error("This live sync snapshot is not valid for the selected event.");
    }
    const sourceDevice = payload.d;
    const incomingRevisions = getSnapshotRevisions(payload);
    liveRevisionStore.synchronize();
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
        if (compareLiveSyncRevisions(incomingRevision, liveRevisionStore.getRevision("attendance", index)) <= 0) return;
        if (initialGuest && local !== incoming) {
            overridden.push(`${record.name}: ${local} -> ${incoming}`);
            return;
        }
        if (local !== incoming) {
            overridden.push(`${record.name}: ${local} -> ${incoming}`);
        }
        liveRevisionStore.acceptIncomingRevision("attendance", index, incomingRevision);
        core.setAttendanceStatus(record, incoming, "live-sync", sourceDevice);
    });

    liveRevisionStore.markObserved();
    liveRevisionStore.persist();
    core.saveAttendance();
    core.renderPreservingScrollCallback();

    if (!showChanges) return;

    if (initialGuest && overridden.length > 0) {
        clientState.awaitingConflictResolution = true;
        core.liveConflictPendingMessage.textContent =
            `${overridden.length} conflicting status${overridden.length === 1 ? "" : "es"} are waiting for the host to resolve.`;
        if (!core.liveConflictPendingDialog.open) core.liveConflictPendingDialog.showModal();
        return;
    }

    if (!initialGuest && clientState.awaitingConflictResolution) {
        clientState.awaitingConflictResolution = false;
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
        || !isRemovedStudentIndices(payload.r, core.state.records.length)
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
            liveRevisionStore.synchronize();
            applyRevisionAwareInspectionStatuses(
                payload.i,
                incomingRevisions.inspection,
                liveInitial,
                payload.d,
            );
            liveRevisionStore.markObserved();
            liveRevisionStore.persist();
        } else {
            applyInspectionStatuses(payload.i, source, payload.d, liveInitial);
        }
        core.mergeEventNotes(payload.n, source, payload.d);
        core.renderPreservingScrollCallback();
        if (!live) {
            await refreshSyncQr();
            core.syncMessage.textContent = payload.i === undefined
                ? "Team notes synced. Share or scan the updated QR code."
                : "Inspection statuses and team notes synced. Share or scan the updated QR code.";
        }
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
    if (!live) {
        await refreshSyncQr();
        core.syncMessage.textContent = discrepancies.size
            ? "Review the flagged differences before applying them."
            : "Ready to scan or share the updated QR code.";
    }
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

async function openQrSnapshotSync(): Promise<void> {
    core.syncMethodDialog.close();
    core.syncMessage.textContent = "Preparing sync QR code and camera...";
    core.syncCanvas.hidden = false;
    core.syncVideo.hidden = false;
    core.syncDialog.showModal();
    void lockSyncOrientation();
    await refreshSyncQr();
    await startSyncCamera();
    core.syncMessage.textContent = "Show this QR code to another device or scan its QR code.";
    new QrSnapshotScanner({
        camera: syncCamera,
        video: core.syncVideo,
        canvas: core.syncScanCanvas,
        context: core.syncScanContext,
        onPayload: applySyncPayload,
        onPayloadError: (syncError) => {
            core.showErrorPopup(syncError instanceof Error ? syncError.message : String(syncError));
        },
        onScanError: (scanError) => stopAfterScanError(core.syncVideo, scanError),
    }).start();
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
        core.liveSyncMessage.textContent = !isHost && !clientState.peer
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
        if (!syncCamera.isScanning(true) || !syncCamera.mediaStream
            || core.liveSyncVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        let detected: { data: string; bytes: Uint8Array } | undefined;
        try {
            detected = syncCamera.detectLiveQrCode(
                core.liveSyncVideo,
                core.liveSyncScanCanvas,
                core.liveSyncScanContext,
            );
        } catch (scanError) {
            stopAfterScanError(core.liveSyncVideo, scanError);
            return;
        }
        if (!syncCamera.isScanning(true) || livePairingMethod !== "qr") return;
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
    if (liveRole === LiveSyncRole.HOST && hostState.peers.size === 0) {
        await createLiveHostOffer();
        return;
    }
    await applyLivePairingMethod();
}

bindSyncUi({
    host: () => createLiveHostOffer().catch((liveError) => {
        setLiveSyncStatus("Live sync could not start");
        core.showErrorPopup(liveError instanceof Error ? liveError.message : String(liveError));
    }),
    join: () => {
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
        return applyLivePairingMethod().catch((liveError) => {
            resetFailedLiveJoin();
            throw liveError;
        });
    },
    pairingMethodChanged: async (method) => {
        livePairingMethod = method;
        await applyLivePairingMethod();
    },
    submitClientOffer: (signal) => handleManualLiveSignal(signal, LiveSyncRole.CLIENT),
    submitHostAnswer: (signal) => handleManualLiveSignal(signal, LiveSyncRole.HOST),
    copyHostOffer: () => copyLiveSignal(core.liveHostOfferText, "offer"),
    generateManualOffer: () => createLiveHostOffer(),
    copyClientAnswer: () => copyLiveSignal(core.liveClientAnswerText, "answer"),
    deviceNameChanged: (name) => {
        if (!core.setDeviceName(name)) return;
        const channel = clientState.channel;
        if (liveRole === LiveSyncRole.CLIENT) {
            if (clientState.deviceNameSent && channel?.readyState === "open") {
                sendClientDeviceName(channel, true);
            }
            return;
        }
        if (liveRole === LiveSyncRole.HOST) {
            hostState.peerNamesAnnounced.forEach((session) => {
                const hostChannel = hostState.channels.get(session);
                if (hostChannel) sendHostDeviceName(session, hostChannel);
            });
        }
    },
    disconnect: disconnectLiveSync,
    liveIndicatorClicked: () => {
        if (liveRole === LiveSyncRole.HOST) {
            renderLiveHostPeers();
            if (!core.liveHostPeerDialog.open) core.liveHostPeerDialog.showModal();
        } else if (liveRole === LiveSyncRole.CLIENT) {
            const hostDeviceId = clientState.hostSyncState?.deviceId || clientState.hostDeviceId;
            showLiveSyncNotice(
                hostDeviceId
                    ? `Connected to ${describeLivePeer("Host", hostDeviceId, clientState.hostDeviceName)}.`
                    : "This device is connected to its live-sync host.",
                "info",
                "lan",
            );
        }
    },
    peerAction: (action, session) => action === "kick"
        ? kickLiveHostPeer(session)
        : downgradeLiveHostPeer(session),
    regenerateLiveOffer: () => createLiveHostOffer(),
    openSyncMethods: () => core.syncMethodDialog.showModal(),
    chooseSnapshotSync: openQrSnapshotSync,
    chooseLiveSync: openLiveSync,
    cameraChanged: (live, deviceId) => live
        ? startSyncCamera(deviceId, core.liveSyncVideo, core.liveCameraSelect, core.liveCameraSelectWrap, true)
        : startSyncCamera(deviceId),
    closeSync: closeSyncDialog,
    backToMethods: backToSyncMethods,
    closeLiveSync: closeLiveSyncDialog,
    closeError: () => {
        if (!core.errorDialogActions.hidden) {
            void app.cancelCurrentEventPassword();
        } else {
            core.errorDialog.close();
        }
    },
    retryError: () => {
        core.errorDialog.close();
        void app.retryCurrentEventPassword();
    },
    cancelError: () => {
        void app.cancelCurrentEventPassword();
    },
    applySyncReview: async () => {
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
        if (core.syncDialog.open) await refreshSyncQr();
        if (liveRole === LiveSyncRole.HOST) await broadcastLiveSnapshot();
    },
});


core.setBroadcastLiveSnapshotCallback(broadcastLiveSnapshot);
core.setReconcileDeferredLiveSyncCallback(reconcileDeferredLiveSync);
