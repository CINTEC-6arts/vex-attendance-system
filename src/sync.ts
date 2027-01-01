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
import { createLiveSessionLifecycle } from "#src/sync/live/sessionLifecycle";
import { createLiveSignalHandler } from "#src/sync/live/shared/signalHandling";
import { createLiveSnapshotQueue } from "#src/sync/live/shared/snapshotQueue";
import { createLivePeerConnectionHandler } from "#src/sync/live/shared/peerConnection";
import { createDeferredSnapshotValidator } from "#src/sync/live/shared/deferredSnapshotValidation";
import { createDeferredStatus } from "#src/sync/live/shared/deferredStatus";
import { createLocalLivePeerState } from "#src/sync/live/shared/peerState";
import { createSyncCameraFlow } from "#src/sync/ui/cameraFlow";
import { createLiveSyncPresentation } from "#src/sync/ui/livePresentation";
import { createLiveQrScanner } from "#src/sync/ui/liveQrScanner";
import { createLiveSyncDialog } from "#src/sync/ui/liveSyncDialog";
import { createPeerSnapshotFactory } from "#src/sync/live/shared/peerSnapshot";
import { createSnapshotMetadataAppender } from "#src/sync/live/shared/snapshotMetadata";
import { createLiveSnapshotReceiver } from "#src/sync/live/shared/snapshotReceiver";
import {
    createHostLiveSyncAnswerHandler,
    createHostLiveSyncOffer,
    type HostLiveSyncOrchestrationDependencies,
} from "#src/sync/live/host/orchestration";
import {
    bindHostLiveSyncChannel,
    type HostLiveSyncChannelDependencies,
    type HostLiveSyncMessageDependencies,
} from "#src/sync/live/host/messages";
import { createSyncConflictReview } from "#src/sync/snapshot/conflictReview";
import { createSyncPayloadApplier } from "#src/sync/snapshot/payloadApplication";
import { createSyncPayloadRouter } from "#src/sync/snapshot/payloadRouter";
import { bindSyncUi } from "#src/sync/uiBindings";
import { createSnapshotDialog } from "#src/sync/ui/snapshotDialog";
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
    type LiveSignalDescription,
} from "#lib/liveSignal";
import {
    getLiveSyncDataTier,
    parseLivePeerSyncState as parseLivePeerSyncStateJson,
    type LivePeerSyncState,
} from "#lib/liveSyncState";
import {
    liveDeviceNamePrefix,
    liveSnapshotPrefix,
    liveSyncStatePrefix,
} from "#lib/liveSyncMessage";
import {
    countDeferredLiveSyncSnapshots,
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
const deferredSnapshotValidator = createDeferredSnapshotValidator({
    getRecipientDeviceId: () => core.state.deviceId,
    getRevisionLengths: () => liveRevisionReconciliation.getLiveRevisionLengths("confidential"),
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
const localLivePeerState = createLocalLivePeerState({
    getEventId: () => core.state.eventId || null,
    getAccessLevel: () => core.state.accessLevel,
    getDeviceId: () => core.state.deviceId,
    getRecordCount: () => core.state.records.length,
    getTeamCount: () => core.state.teams.length,
    isProofRequired: () => core.state.liveSyncProofRequired,
    getDatasetHash: () => core.getDatasetHash(),
    getInspectionDatasetHash: () => core.getInspectionDatasetHash(),
});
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
type LivePairingMethod = "qr" | "manual";
const persistedHostPeers = liveSessionStore.peers;
let liveRole: LiveSyncRole | null = liveSessionStore.session?.role || null;
let livePairingMethod: LivePairingMethod = "qr";
const liveQrScanner = createLiveQrScanner({
    camera: syncCamera,
    video: core.liveSyncVideo,
    canvas: core.liveSyncScanCanvas,
    context: core.liveSyncScanContext,
    getPairingMethod: () => livePairingMethod,
    handleLiveSignal: handleLiveQrBytes,
    applySyncPayload: (raw) => applySyncPayload(raw),
    showError: (syncError) => core.showErrorPopup(
        syncError instanceof Error ? syncError.message : String(syncError),
    ),
    onScanError: (scanError) => stopAfterScanError(core.liveSyncVideo, scanError),
});
const liveSyncDialog = createLiveSyncDialog({
    getRole: () => liveRole,
    getPairingMethod: () => livePairingMethod,
    hasClientPeer: () => clientState.peer !== null,
    hasHostPeers: () => hostState.peers.size > 0,
    setLiveScanRunner: (runner) => {
        liveScanRunner = runner;
    },
    syncMethodDialog: core.syncMethodDialog,
    liveSyncDialog: core.liveSyncDialog,
    liveSyncCanvas: core.liveSyncCanvas,
    liveSyncVideo: core.liveSyncVideo,
    hostButton: core.hostWebRTCButton,
    joinButton: core.joinWebRTCButton,
    disconnectButton: core.disconnectWebRTCButton,
    regenerateLiveQrButton: core.regenerateLiveQrButton,
    liveSyncMessage: core.liveSyncMessage,
    liveSyncStatus: core.liveSyncStatus,
    refreshDeferredStatus: refreshDeferredSyncStatus,
    lockOrientation: () => syncCameraFlow.lockOrientation(),
    updatePairingPresentation: updateLivePairingPresentation,
    broadcastDeviceCount: broadcastLiveDeviceCount,
    createHostOffer: createLiveHostOffer,
    applyPairingMethod: applyLivePairingMethod,
    runLiveScanner: liveQrScanner.run,
    showError: (syncError) => core.showErrorPopup(syncError),
});
const snapshotDialog = createSnapshotDialog({
    camera: syncCamera,
    syncMethodDialog: core.syncMethodDialog,
    syncDialog: core.syncDialog,
    syncMessage: core.syncMessage,
    syncCanvas: core.syncCanvas,
    syncVideo: core.syncVideo,
    scanCanvas: core.syncScanCanvas,
    scanContext: core.syncScanContext,
    lockOrientation: () => syncCameraFlow.lockOrientation(),
    refreshQr: refreshSyncQr,
    startCamera: () => startSyncCamera(),
    applyPayload: (raw) => applySyncPayload(raw),
    showError: (message) => core.showErrorPopup(message),
    onScanError: stopAfterScanError,
});
const livePresentation = createLiveSyncPresentation({
    getRole: () => liveRole,
    getPairingMethod: () => livePairingMethod,
    getLiveScanRunner: () => liveScanRunner,
    isLiveCameraScanning: () => syncCamera.isScanning(true),
    hasLiveCameraStream: () => syncCamera.mediaStream !== null,
    startLiveCamera: () => startSyncCamera(
        undefined,
        core.liveSyncVideo,
        core.liveCameraSelect,
        core.liveCameraSelectWrap,
        true,
    ),
    stopCamera: stopSyncCamera,
    renderHostPeers: renderLiveHostPeers,
    liveSyncStatus: core.liveSyncStatus,
    livePairingMethod: core.livePairingMethod,
    liveHostOfferText: core.liveHostOfferText,
    liveClientAnswerText: core.liveClientAnswerText,
    liveQrPanel: core.liveQrPanel,
    liveScannerPanel: core.liveScannerPanel,
    liveManualPanel: core.liveManualPanel,
    liveSyncCanvas: core.liveSyncCanvas,
    liveSyncVideo: core.liveSyncVideo,
    liveSyncDialog: core.liveSyncDialog,
    regenerateLiveQrButton: core.regenerateLiveQrButton,
    liveHostOfferWrap: core.liveHostOfferWrap,
    liveHostAnswerForm: core.liveHostAnswerForm,
    liveClientOfferForm: core.liveClientOfferForm,
    liveClientAnswerWrap: core.liveClientAnswerWrap,
    hostButton: core.hostWebRTCButton,
    joinButton: core.joinWebRTCButton,
    disconnectButton: core.disconnectWebRTCButton,
    liveSyncMessage: core.liveSyncMessage,
    liveHostAnswerText: core.liveHostAnswerText,
    liveClientOfferText: core.liveClientOfferText,
    liveHostPeerDialog: core.liveHostPeerDialog,
    liveSyncSuccessMessage: core.liveSyncSuccessMessage,
    liveSyncSuccessIcon: core.liveSyncSuccessIcon,
    liveSyncSuccessDialog: core.liveSyncSuccessDialog,
    syncToastMessage: core.syncToastMessage,
    syncToast: core.syncToast,
    liveSyncIndicator: core.liveSyncIndicator,
    liveSyncDeviceCount: core.liveSyncDeviceCount,
    liveDeferredSyncStatus: core.liveDeferredSyncStatus,
});
const deferredStatus = createDeferredStatus({
    hostState,
    clientState,
    getRole: () => liveRole,
    getEventId: () => core.state.eventId,
    countSnapshots: countDeferredLiveSyncSnapshots,
    setStatus: livePresentation.setDeferredSyncStatus,
});
const syncCameraFlow = createSyncCameraFlow({
    camera: syncCamera,
    syncVideo: core.syncVideo,
    liveSyncVideo: core.liveSyncVideo,
    cameraSelect: core.cameraSelect,
    cameraSelectWrap: core.cameraSelectWrap,
    liveCameraSelect: core.liveCameraSelect,
    liveCameraSelectWrap: core.liveCameraSelectWrap,
    syncDialog: core.syncDialog,
    liveSyncDialog: core.liveSyncDialog,
    syncMethodDialog: core.syncMethodDialog,
    getLivePairingMethod: () => livePairingMethod,
    resetFailedLiveJoin,
    showError: core.showErrorPopup,
});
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
const acceptHostLiveSyncAnswer = createHostLiveSyncAnswerHandler({
    state: hostState,
    getRole: () => liveRole,
    setMessage: (message) => {
        core.liveSyncMessage.textContent = message;
    },
    showNotice: showLiveSyncNotice,
});
const livePeerConnectionHandler = createLivePeerConnectionHandler({
    getRole: () => liveRole,
    getClientDeviceCount: () => clientState.deviceCount,
    getCurrentClientChannel,
    isIntentionallyClosed: (channel) => intentionallyClosedLiveChannels.has(channel),
    getOpenHostChannelCount,
    broadcastDeviceCount: broadcastLiveDeviceCount,
    setStatus: setLiveSyncStatus,
    setIndicator: setLiveSyncIndicator,
    showNotice: showLiveSyncNotice,
    startKeepAlive: startLiveKeepAlive,
    stopKeepAlive: stopLiveKeepAlive,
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
    validateSnapshot: deferredSnapshotValidator,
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
const liveSessionLifecycle = createLiveSessionLifecycle({
    hostState,
    clientState,
    persistedHostPeers,
    getRole: () => liveRole,
    setRole: (role) => {
        liveRole = role;
    },
    stopCamera: stopSyncCamera,
    stopKeepAlive: liveSyncKeepAlive.stop,
    closeChannel: closeLiveChannelIntentionally,
    persistSession: persistLiveSession,
    clearSession: () => liveSessionStore.clear(),
    setDeferredStatus: setDeferredSyncStatus,
    resetFailedJoinUi: resetFailedLiveJoinUi,
    resetDisconnectedUi: resetDisconnectedLiveSyncUi,
});
const intentionallyClosedLiveChannels = new WeakSet<RTCDataChannel>();
const liveSnapshotQueue = createLiveSnapshotQueue({
    receiveSnapshot: receiveLiveSnapshot,
    showError: (syncError) => core.showErrorPopup(
        syncError instanceof Error ? syncError.message : String(syncError),
    ),
});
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
const liveSignalHandler = createLiveSignalHandler({
    joinOffer: joinLiveHostOffer,
    acceptAnswer: acceptLiveHostAnswer,
});
const syncPayloadRouter = createSyncPayloadRouter({
    handleLiveSignal: handleLiveQr,
    requireConfidentialAccess,
    receiveLiveSnapshot: (raw) => liveSnapshotReceiver.receive(raw),
    applySnapshotPayload: (raw, liveInitial, live, isCurrent) =>
        syncPayloadApplier.apply(raw, liveInitial, live, isCurrent),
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
    syncCameraFlow.stop();
}

function resetFailedLiveJoin(): void {
    liveSessionLifecycle.resetFailedJoin();
}

function resetFailedLiveJoinUi(): void {
    livePresentation.resetFailedJoinUi();
}

async function lockSyncOrientation(): Promise<void> {
    await syncCameraFlow.lockOrientation();
}

function unlockSyncOrientation(): void {
    syncCameraFlow.unlockOrientation();
}

async function startSyncCamera(
    deviceId?: string,
    video: HTMLVideoElement = core.syncVideo,
    select: HTMLSelectElement = core.cameraSelect,
    selectWrap: HTMLElement = core.cameraSelectWrap,
    live: boolean = false,
): Promise<void> {
    await syncCameraFlow.start(deviceId, video, select, selectWrap, live);
}

function stopAfterScanError(video: HTMLVideoElement, scanError: unknown): void {
    syncCameraFlow.stopAfterScanError(video, scanError);
}

function closeSyncDialog(): void {
    syncCameraFlow.closeSnapshotDialog();
}

function closeLiveSyncDialog(): void {
    syncCameraFlow.closeLiveDialog();
}

function closeLiveChannelIntentionally(channel: RTCDataChannel): void {
    intentionallyClosedLiveChannels.add(channel);
    if (channel.readyState !== "closed") channel.close();
}

function disconnectLiveSync(): void {
    liveSessionLifecycle.disconnect();
}

function resetDisconnectedLiveSyncUi(): void {
    livePresentation.resetDisconnectedUi();
}

function backToSyncMethods(fromSnapshot: boolean): void {
    syncCameraFlow.backToMethods(fromSnapshot);
}

async function refreshSyncQr(): Promise<void> {
    const payload = await createSyncPayload(liveRole === LiveSyncRole.HOST ? "hub" : "device");
    await QRCode.toCanvas(core.syncCanvas, payload, { errorCorrectionLevel: "M", margin: 2, width: 320 });
}

function setLiveSyncStatus(message: string, connected: boolean = false): void {
    livePresentation.setLiveSyncStatus(message, connected);
}

async function getLivePeerSyncState(): Promise<LivePeerSyncState> {
    return localLivePeerState.get();
}

function parseLivePeerSyncState(message: string): LivePeerSyncState {
    return parseLivePeerSyncStateJson(message.slice(liveSyncStatePrefix.length));
}

function updateLivePairingPresentation(): void {
    livePresentation.updateLivePairingPresentation();
}

async function applyLivePairingMethod(): Promise<void> {
    return livePresentation.applyPairingMethod();
}

function showLiveSyncNotice(
    message: string,
    state: "success" | "warning" | "info" = "success",
    icon: string = state === "success" ? "check_circle" : "info",
): void {
    livePresentation.showLiveSyncNotice(message, state, icon);
}

function showSyncToast(message: string, hasOverrides: boolean = false): void {
    livePresentation.showSyncToast(message, hasOverrides);
}

function setLiveSyncIndicator(active: boolean, detail: string, deviceCount: number = 0): void {
    livePresentation.setLiveSyncIndicator(active, detail, deviceCount);
}

function setDeferredSyncStatus(message: string): void {
    livePresentation.setDeferredSyncStatus(message);
}

async function refreshDeferredSyncStatus(eventId: string = core.state.eventId): Promise<void> {
    return deferredStatus.refresh(eventId);
}

function broadcastDeferredQueueStatus(eventId: string, pendingCount: number): void {
    deferredStatus.broadcast(eventId, pendingCount);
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
    livePeerConnectionHandler.handle(peer);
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
    liveSnapshotQueue.queueSnapshot(raw, remoteState, isCurrent, hostSession, channel);
}

function reconcileDeferredLiveSync(eventId: string): Promise<void> {
    return liveSnapshotQueue.run(() => deferredReconciliation.reconcile(eventId));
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
    return acceptHostLiveSyncAnswer(payload);
}

async function handleLiveQr(raw: string): Promise<boolean> {
    return liveSignalHandler.handleQr(raw);
}

async function handleLiveQrBytes(raw: Uint8Array): Promise<boolean> {
    return liveSignalHandler.handleQrBytes(raw);
}

async function handleManualLiveSignal(raw: string, expectedRole: LiveSyncRole): Promise<void> {
    return liveSignalHandler.handleManual(raw, expectedRole);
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
    return syncPayloadRouter(raw, liveInitial, live, isCurrent);
}

async function openQrSnapshotSync(): Promise<void> {
    await snapshotDialog.open();
}

async function openLiveSync(): Promise<void> {
    await liveSyncDialog.open();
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
