import * as QRCode from "qrcode";
import * as core from "#src/core";
import * as app from "#src/app";
import { BrowserSyncCamera } from "#src/sync/snapshot/browserCamera";
import { ClientLiveSyncState } from "#src/sync/live/client/state";
import { createClientPeerSynchronizer } from "#src/sync/live/client/synchronization";
import {
    joinLiveSyncHostOffer,
    type ClientLiveSyncOrchestrationDependencies,
} from "#src/sync/live/client/orchestration";
import {
    bindClientLiveSyncChannel,
    type ClientLiveSyncChannelDependencies,
    type ClientLiveSyncMessageDependencies,
} from "#src/sync/live/client/messages";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createHostPeerSynchronizer } from "#src/sync/live/host/synchronization";
import { createHostPeerManagement } from "#src/sync/live/host/peerManagement";
import { createLiveSyncAuthentication } from "#src/sync/live/shared/authentication";
import { createLiveSyncKeepAlive } from "#src/sync/live/shared/keepAlive";
import { createDeferredSync } from "#src/sync/live/shared/deferredSync";
import { createDeferredReconciliation } from "#src/sync/live/shared/deferredReconciliation";
import { createLiveRevisionReconciliation } from "#src/sync/live/shared/revisionReconciliation";
import { createLiveSnapshotApplier } from "#src/sync/live/shared/snapshotApplication";
import { createPeerSnapshotFactory } from "#src/sync/live/shared/peerSnapshot";
import { createSnapshotMetadataAppender } from "#src/sync/live/shared/snapshotMetadata";
import { createLiveSnapshotReceiver } from "#src/sync/live/shared/snapshotReceiver";
import {
    createHostLiveSyncOffer,
    type HostLiveSyncOrchestrationDependencies,
} from "#src/sync/live/host/orchestration";
import {
    bindHostLiveSyncChannel,
    type HostLiveSyncChannelDependencies,
    type HostLiveSyncMessageDependencies,
} from "#src/sync/live/host/messages";
import { QrSnapshotScanner } from "#src/sync/snapshot/qrScanner";
import { createSyncConflictReview } from "#src/sync/snapshot/conflictReview";
import { createSyncPayloadApplier } from "#src/sync/snapshot/payloadApplication";
import { bindSyncUi } from "#src/sync/uiBindings";
import { createLocalWebRtcSignal } from "#src/sync/live/shared/webrtcNegotiation";
import {
    bindIncomingWebRtcDataChannel,
    bindWebRtcPeerState,
} from "#src/sync/live/shared/webrtcTransport";
import { BrowserLiveSessionStore, LiveSyncRole, type PersistedHostPeer } from "#src/sync/live/shared/sessionStore";
import { BrowserLiveRevisionStore } from "#src/sync/live/shared/revisionStore";
import { unpackInspectionStatuses } from "#lib/inspectionSync";
import {
    applyInspectionStatuses,
    createSyncPayload,
    decodePackedStatuses,
    inspectionStatusCodes,
} from "#src/sync/snapshot/data";
import { createPermissiveLiveSnapshot } from "#lib/liveSyncPayload";
import {
    isLiveSyncMetadata,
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
import {
    liveDeferredStatusPrefix,
    liveDeviceNamePrefix,
    liveSnapshotPrefix,
    liveSyncStatePrefix,
} from "#lib/liveSyncMessage";
import {
    countDeferredLiveSyncSnapshots,
    type DeferredLiveSyncEnvelope,
} from "#lib/liveSyncDeferred";

const syncCamera = new BrowserSyncCamera();
const liveRevisionStore = new BrowserLiveRevisionStore();
const liveSnapshotMetadataAppender = createSnapshotMetadataAppender({
    revisionStore: liveRevisionStore,
    getDeviceId: () => core.state.deviceId,
});
const liveRevisionReconciliation = createLiveRevisionReconciliation({
    revisionStore: liveRevisionStore,
    getRecordCount: () => core.state.records.length,
    getInspectionTeamCount: () => core.getEventInspectionTeams().length,
    getInspectionTeams: () => core.getEventInspectionTeams(),
    getRemovedStudentIndices: () => core.getRemovedStudentIndices(),
    getTeamInspectionStatus: (teamCode, division) =>
        core.getTeamInspectionStatus(teamCode, division),
    setInspectionStatus: (teamCode, division, status, sourceDevice) =>
        core.setInspectionStatus(teamCode, division, status, "live-sync", sourceDevice),
    saveInspection: () => core.saveInspection(),
    mergeRemovedStudentIndices: (indices, sourceDevice) =>
        core.mergeRemovedStudentIndices(indices, "live-sync", sourceDevice),
    unpackInspectionStatuses,
    inspectionStatusCodes,
    notInspectedStatus: core.InspectionStatus.NOT_INSPECTED,
});
const liveSessionStore = new BrowserLiveSessionStore(core.showErrorPopup);
const syncConflictReview = createSyncConflictReview({
    statusTally: core.syncStatusTally,
    statusTallyTemplate: core.syncStatusTallyTemplate,
    reviewTableTemplate: core.syncReviewTableTemplate,
    reviewRowTemplate: core.syncReviewRowTemplate,
    reviewList: core.syncReviewList,
    conflictHeading: core.syncConflictHeading,
    conflictIcon: core.syncConflictIcon,
    conflictLabelText: core.syncConflictLabelText,
    applyReviewButton: core.applySyncReviewButton,
    reviewSummary: core.syncReviewSummary,
    reviewDialog: core.syncReviewDialog,
    child: core.child,
    getAttendanceStatus: core.getAttendanceStatus,
    setAttendanceStatus: (record, status, source, sourceDevice) =>
        core.setAttendanceStatus(record, status, source, sourceDevice),
    attendanceKey: core.attendanceKey,
    isAttendanceStatus: core.isAttendanceStatus,
    attendanceStatus: core.AttendanceStatus,
});
const syncPayloadApplier = createSyncPayloadApplier({
    revisionStore: liveRevisionStore,
    conflictReview: syncConflictReview,
    getEventId: () => core.state.eventId,
    getAccessLevel: () => core.state.accessLevel,
    getRecords: () => core.state.records,
    getDatasetHash: () => core.getDatasetHash(),
    getInspectionDatasetHash: () => core.getInspectionDatasetHash(),
    requireConfidentialAccess,
    getSnapshotRevisions: liveRevisionReconciliation.getSnapshotRevisions,
    applyLiveInspectionStatuses: liveRevisionReconciliation.applyInspectionStatuses,
    applyInspectionStatuses,
    mergeEventNotes: (notes, source, sourceDevice) =>
        core.mergeEventNotes(notes, source, sourceDevice),
    mergeRemovedStudentIndices: (indices, source, sourceDevice) =>
        core.mergeRemovedStudentIndices(indices, source, sourceDevice),
    decodePackedStatuses,
    isAttendanceStatus: core.isAttendanceStatus,
    getUnprocessedStatus: () => core.AttendanceStatus.UNPROCESSED,
    attendanceStatuses: core.attendanceStatuses,
    getAttendanceStatus: core.getAttendanceStatus,
    setAttendanceStatus: (record, status, source, sourceDevice) =>
        core.setAttendanceStatus(record, status, source, sourceDevice),
    saveAttendance: () => core.saveAttendance(),
    renderPreservingScroll: () => core.renderPreservingScrollCallback(),
    refreshSyncQr,
    setSyncMessage: (message) => {
        core.syncMessage.textContent = message;
    },
});
const hostState = new HostLiveSyncState();
const clientState = new ClientLiveSyncState(liveSessionStore.session?.hostDeviceId || null);
const liveSnapshotApplier = createLiveSnapshotApplier({
    clientState,
    revisionStore: liveRevisionStore,
    getEventId: () => core.state.eventId,
    getRecords: () => core.state.records,
    requireConfidentialAccess,
    getDatasetHash: () => core.getDatasetHash(),
    mergeEventNotes: (notes, sourceDevice) =>
        core.mergeEventNotes(notes, "live-sync", sourceDevice),
    getSnapshotRevisions: liveRevisionReconciliation.getSnapshotRevisions,
    applyRemovedStudents: liveRevisionReconciliation.applyRemovedStudents,
    applyInspectionStatuses: liveRevisionReconciliation.applyInspectionStatuses,
    decodePackedStatuses,
    isAttendanceStatus: core.isAttendanceStatus,
    getUnprocessedStatus: () => core.AttendanceStatus.UNPROCESSED,
    getAttendanceStatus: core.getAttendanceStatus,
    setAttendanceStatus: (record, status, sourceDevice) =>
        core.setAttendanceStatus(record, status, "live-sync", sourceDevice),
    saveAttendance: () => core.saveAttendance(),
    renderPreservingScroll: () => core.renderPreservingScrollCallback(),
    setPendingConflictMessage: (message) => {
        core.liveConflictPendingMessage.textContent = message;
    },
    isPendingConflictDialogOpen: () => core.liveConflictPendingDialog.open,
    showPendingConflictDialog: () => core.liveConflictPendingDialog.showModal(),
    closePendingConflictDialog: () => core.liveConflictPendingDialog.close(),
    showSyncToast,
});
let liveScanRunner: (() => void) | null = null;
let lastScannedPayload = "";
let lastScannedAt = 0;
type LivePairingMethod = "qr" | "manual";
const persistedHostPeers = liveSessionStore.peers;
let liveRole: LiveSyncRole | null = liveSessionStore.session?.role || null;
let livePairingMethod: LivePairingMethod = "qr";
const hostPeerManagement = createHostPeerManagement({
    state: hostState,
    persistedPeers: persistedHostPeers,
    isHost: () => liveRole === LiveSyncRole.HOST,
    rememberPeer: rememberHostPeer,
    persistSession: persistLiveSession,
    describePeer: describeLivePeer,
    confirmDisconnect: (message) => core.confirmPopup(
        message,
        { title: "Kick client?", confirmLabel: "Kick" },
    ),
    liveHostPeerPanel: core.liveHostPeerPanel,
    liveHostPeerList: core.liveHostPeerList,
    setStatus: setLiveSyncStatus,
    setIndicator: setLiveSyncIndicator,
});
const peerSnapshotFactory = createPeerSnapshotFactory({
    getPayloadRole: () => liveRole === LiveSyncRole.HOST ? "hub" : "device",
    getEventId: () => core.state.eventId,
    getAccessLevel: () => core.state.accessLevel,
    getDataTier: getLiveSyncDataTier,
    createPayload: createSyncPayload,
    createPermissiveSnapshot: createPermissiveLiveSnapshot,
});
const deferredSync = createDeferredSync({
    hostState,
    clientState,
    getLocalState: () => ({
        eventId: core.state.eventId,
        accessLevel: core.state.accessLevel,
        deviceId: core.state.deviceId,
        key: core.state.liveSyncDeferredKey,
    }),
    getEventIds: () => core.events.map((event) => event.id),
    getPayloadRole: () => liveRole === LiveSyncRole.HOST ? "hub" : "device",
    createPayload: createSyncPayload,
    addSnapshotMetadata: liveSnapshotMetadataAppender.add,
    refreshStatus: refreshDeferredSyncStatus,
    broadcastQueueStatus: broadcastDeferredQueueStatus,
    reconcile: reconcileDeferredLiveSync,
    showError: (message) => core.showErrorPopup(message),
});
const deferredReconciliation = createDeferredReconciliation({
    failedSnapshotIds: deferredSync.failedSnapshotIds,
    getKey: () => core.state.liveSyncDeferredKey,
    isCurrent: (eventId, key) => liveRole === LiveSyncRole.HOST
        && core.state.eventId === eventId
        && core.state.accessLevel === "confidential"
        && core.state.liveSyncDeferredKey === key,
    shouldBroadcast: (eventId) => liveRole === LiveSyncRole.HOST
        && core.state.eventId === eventId
        && core.state.accessLevel === "confidential",
    getCurrentEventId: () => core.state.eventId,
    validateSnapshot: validateDeferredSnapshot,
    applySnapshot: (raw, isCurrent) => applyLiveSnapshot(raw, false, false, isCurrent),
    setApplyingSnapshot: (applying) => {
        core.syncRuntime.liveApplyingSnapshot = applying;
    },
    refreshStatus: refreshDeferredSyncStatus,
    broadcastQueueStatus: broadcastDeferredQueueStatus,
    broadcastSnapshot: broadcastLiveSnapshot,
    showError: (message) => core.showErrorPopup(message),
});
const liveSyncKeepAlive = createLiveSyncKeepAlive({
    hostState,
    clientState,
    getRole: () => liveRole,
    broadcastDeviceCount: broadcastLiveDeviceCount,
    resendDeferredSnapshots: deferredSync.resendSnapshots,
    showError: (error) => core.showErrorPopup(error instanceof Error ? error.message : String(error)),
});
const intentionallyClosedLiveChannels = new WeakSet<RTCDataChannel>();
let liveSnapshotReceiveQueue: Promise<void> = Promise.resolve();
const liveSyncAuthentication = createLiveSyncAuthentication({
    hostState,
    clientState,
    persistedHostPeers,
    getLocalAuthState: () => ({
        eventId: core.state.eventId,
        accessLevel: core.state.accessLevel,
        proofKey: core.state.liveSyncProofKey,
        proofRequired: core.state.liveSyncProofRequired,
    }),
    rememberHostPeer,
    persistSession: persistLiveSession,
    renderHostPeers: renderLiveHostPeers,
    syncHostPeer: syncLiveHostPeer,
    syncClientPeer: syncLiveClientPeer,
});
const hostPeerSynchronizer = createHostPeerSynchronizer({
    state: hostState,
    getLocalSyncState: getLivePeerSyncState,
    isApplyingSnapshot: () => core.syncRuntime.liveApplyingSnapshot,
    peerRequiresProof: liveSyncAuthentication.peerRequiresProof,
    createChallenge: liveSyncAuthentication.createChallenge,
    createPeerSnapshot: peerSnapshotFactory.create,
    getEventId: () => core.state.eventId,
    getAccessLevel: () => core.state.accessLevel,
    addSnapshotMetadata: liveSnapshotMetadataAppender.add,
});
const clientPeerSynchronizer = createClientPeerSynchronizer({
    state: clientState,
    getLocalSyncState: getLivePeerSyncState,
    isApplyingSnapshot: () => core.syncRuntime.liveApplyingSnapshot,
    sendAuthChallenge: liveSyncAuthentication.sendClientAuthChallenge,
    peerRequiresProof: liveSyncAuthentication.peerRequiresProof,
    createPeerSnapshot: peerSnapshotFactory.create,
    getEventId: () => core.state.eventId,
    getAccessLevel: () => core.state.accessLevel,
    createAndSendDeferredSnapshot: deferredSync.createAndSendSnapshot,
    addSnapshotMetadata: liveSnapshotMetadataAppender.add,
    sendDeviceName: sendClientDeviceName,
});
const liveSnapshotReceiver = createLiveSnapshotReceiver({
    hostState,
    clientState,
    getRole: () => liveRole,
    getEventId: () => core.state.eventId,
    getLocalSyncState: getLivePeerSyncState,
    getRevisionLengths: liveRevisionReconciliation.getLiveRevisionLengths,
    getDataTier: getLiveSyncDataTier,
    peerRequiresProof: liveSyncAuthentication.peerRequiresProof,
    setApplyingSnapshot: (applying) => {
        core.syncRuntime.liveApplyingSnapshot = applying;
    },
    applySyncPayload,
    applyConfidentialSnapshot: applyLiveSnapshot,
    syncHostPeers: async () => {
        await Promise.all([...hostState.channels.keys()].map((session) => syncLiveHostPeer(session)));
    },
});
const hostMessageDependencies: HostLiveSyncMessageDependencies = {
    state: hostState,
    persistedPeers: persistedHostPeers,
    getSyncAccess: () => ({
        eventId: core.state.eventId,
        accessLevel: core.state.accessLevel,
        proofRequired: core.state.liveSyncProofRequired,
    }),
    handleAuthMessage: liveSyncAuthentication.handleHostAuthMessage,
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
    handleDeferredSnapshot: deferredSync.handleReceivedSnapshot,
    queueSnapshot: (payload, remoteState, isCurrent, session, channel) =>
        queueLiveSnapshot(payload, remoteState, isCurrent, session, channel),
};
const clientMessageDependencies: ClientLiveSyncMessageDependencies = {
    state: clientState,
    handleAuthMessage: liveSyncAuthentication.handleClientAuthMessage,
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
    resendDeferredSnapshots: deferredSync.resendSnapshots,
    handleDeferredSnapshotAck: deferredSync.handleAcknowledgement,
    handleDeferredQueueStatus: deferredSync.handleQueueStatus,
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
    hostPeerManagement.renderPeers();
}

async function kickLiveHostPeer(session: string): Promise<void> {
    return hostPeerManagement.kickPeer(session);
}

function downgradeLiveHostPeer(session: string): void {
    hostPeerManagement.downgradePeer(session);
}

function broadcastLiveDeviceCount(force: boolean = false): void {
    hostPeerManagement.broadcastDeviceCount(force);
}

function clearHostKeepAliveState(session: string): void {
    liveSyncKeepAlive.clearHostState(session);
}

function recordHostKeepAlive(session: string): void {
    liveSyncKeepAlive.recordHostHeartbeat(session);
}

function startLiveKeepAlive(): void {
    liveSyncKeepAlive.start();
}

function stopLiveKeepAlive(): void {
    liveSyncKeepAlive.stop();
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

async function syncLiveHostPeer(session: string): Promise<void> {
    return hostPeerSynchronizer.syncPeer(session);
}

function syncLiveClientPeer(): Promise<void> {
    return clientPeerSynchronizer.syncPeer();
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
    return liveSnapshotReceiver.receive(raw, remoteState, hostSession, isCurrent, channel);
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

function validateDeferredSnapshot(raw: string, envelope: DeferredLiveSyncEnvelope): void {
    const payload = JSON.parse(raw) as core.ParsedSyncPayload;
    if (payload.v !== 6
        || payload.m !== "confidential"
        || payload.e !== envelope.eventId
        || payload.h !== envelope.datasetHash
        || envelope.recipientDeviceId !== core.state.deviceId
        || !payload.d
        || payload.d.id !== envelope.senderDeviceId
        || payload.d.role !== "device"
        || !isLiveSyncMetadata(
            payload.live,
            liveRevisionReconciliation.getLiveRevisionLengths("confidential"),
        )
        || payload.live.sequence !== envelope.sequence) {
        throw new Error("The encrypted update metadata does not match its snapshot.");
    }
}

function reconcileDeferredLiveSync(eventId: string): Promise<void> {
    return serializeLiveSnapshotTask(() => deferredReconciliation.reconcile(eventId));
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
    return liveSnapshotApplier.apply(raw, showChanges, initialGuest, isCurrent);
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
    await syncPayloadApplier.apply(raw, liveInitial, live, isCurrent);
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
        const appliedCount = syncConflictReview.applySelected();
        core.saveAttendance();
        core.renderPreservingScrollCallback();
        syncConflictReview.clear();
        core.syncReviewDialog.close();
        core.syncMessage.textContent = `Applied ${appliedCount} reviewed status${appliedCount === 1 ? "" : "es"}.`;
        if (core.syncDialog.open) await refreshSyncQr();
        if (liveRole === LiveSyncRole.HOST) await broadcastLiveSnapshot();
    },
});


core.setBroadcastLiveSnapshotCallback(broadcastLiveSnapshot);
core.setReconcileDeferredLiveSyncCallback(reconcileDeferredLiveSync);
