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
import { createLiveDeviceIdentity, describeLivePeer } from "#src/sync/live/shared/deviceIdentity";
import { createLiveSnapshotBroadcaster } from "#src/sync/live/shared/snapshotBroadcast";
import { createIntentionalChannelCloser } from "#src/sync/live/shared/intentionalChannel";
import { createLiveSignalClipboard } from "#src/sync/ui/liveSignalClipboard";
import { createLiveSyncActions } from "#src/sync/ui/liveSyncActions";
import { createSyncCameraFlow } from "#src/sync/ui/cameraFlow";
import { createLiveSyncPresentation } from "#src/sync/ui/livePresentation";
import { createLiveQrScanner } from "#src/sync/ui/liveQrScanner";
import { createLiveSyncDialog } from "#src/sync/ui/liveSyncDialog";
import { updatePairingCodeSlots } from "#src/sync/ui/pairingCodeSlots";
import { createPeerSnapshotFactory } from "#src/sync/live/shared/peerSnapshot";
import { createServerMediatedPairing } from "#src/sync/live/serverMediatedPairing";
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
import { bindSyncUi } from "#src/sync/ui/bindings";
import { createSnapshotDialog } from "#src/sync/ui/snapshotDialog";
import { createLocalWebRtcSignal } from "#src/sync/live/shared/webrtcNegotiation";
import {
    bindIncomingWebRtcDataChannel,
    bindWebRtcPeerState,
} from "#src/sync/live/shared/webrtcTransport";
import { BrowserLiveSessionStore, LiveSyncRole } from "#src/sync/live/shared/sessionStore";
import { BrowserLiveRevisionStore } from "#src/sync/live/shared/revisionStore";
import { unpackInspectionStatuses } from "#lib/inspectionSync";
import {
    applyInspectionStatuses,
    createSyncPayload,
    decodePackedStatuses,
    inspectionStatusCodes,
} from "#src/sync/snapshot/payloadData";
import { createPermissiveLiveSnapshot } from "#lib/liveSyncPayload";
import {
    decodeLiveSignalPayload,
    type LiveSignalDescription,
} from "#lib/liveSignal";
import {
    getLiveSyncDataTier,
    parseLivePeerSyncState as parseLivePeerSyncStateJson,
    type LivePeerSyncState,
} from "#lib/liveSyncState";
import {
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
    recordLiveAttendanceResolution: (record) => {
        const index = core.state.records.indexOf(record);
        if (index < 0) throw new Error("The live-sync conflict target is no longer in this event.");
        liveRevisionStore.recordResolution("attendance", index);
    },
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
    getSnapshotChanges: liveRevisionReconciliation.getSnapshotChanges,
    applyLiveInspectionStatuses: liveRevisionReconciliation.applyInspectionStatuses,
    applyLiveRemovedStudents: liveRevisionReconciliation.applyRemovedStudents,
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
    getSnapshotChanges: liveRevisionReconciliation.getSnapshotChanges,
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
let serverMediatedPairing: ReturnType<typeof createServerMediatedPairing> | null = null;
type LivePairingMethod = "qr" | "manual";
const persistedHostPeers = liveSessionStore.peers;
let liveRole: LiveSyncRole | null = liveSessionStore.session?.role || null;
let livePairingMethod: LivePairingMethod = "qr";
const liveChannelCloser = createIntentionalChannelCloser();
const liveDeviceIdentity = createLiveDeviceIdentity({
    hostState,
    clientState,
    sessionStore: liveSessionStore,
    getRole: () => liveRole,
    getDeviceName: () => core.state.deviceName,
    showError: (nameError) => core.showErrorPopup(
        nameError instanceof Error ? nameError.message : String(nameError),
    ),
});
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
    liveSyncMessage: core.liveSyncMessage,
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
const liveSignalClipboard = createLiveSignalClipboard({
    canWriteClipboard: () => Boolean(navigator.clipboard?.writeText),
    writeClipboard: (value) => navigator.clipboard.writeText(value),
    setMessage: (message) => {
        core.liveSyncMessage.textContent = message;
    },
    showError: (message) => core.showErrorPopup(message),
});
const liveSyncActions = createLiveSyncActions({
    hostState,
    clientState,
    getRole: () => liveRole,
    setRole: (role) => {
        liveRole = role;
    },
    getPairingMethod: () => livePairingMethod,
    setPairingMethod: (method) => {
        livePairingMethod = method;
    },
    persistSession: liveDeviceIdentity.persistSession,
    createHostOffer: createLiveHostOffer,
    applyPairingMethod: applyLivePairingMethod,
    updatePairingPresentation: updateLivePairingPresentation,
    resetFailedJoin: resetFailedLiveJoin,
    setStatus: setLiveSyncStatus,
    setMessage: (message) => {
        core.liveSyncMessage.textContent = message;
    },
    prepareJoinUi: () => {
        core.hostWebRTCButton.disabled = true;
        core.joinWebRTCButton.disabled = true;
        core.disconnectWebRTCButton.disabled = false;
        core.regenerateLiveQrButton.hidden = true;
    },
    setDeviceName: (name) => core.setDeviceName(name),
    sendClientDeviceName: liveDeviceIdentity.sendClientDeviceName,
    sendHostDeviceName: liveDeviceIdentity.sendHostDeviceName,
    showHostPeers: () => {
        renderLiveHostPeers();
        if (!core.liveHostPeerDialog.open) core.liveHostPeerDialog.showModal();
    },
    describeHost: (deviceId, deviceName) =>
        describeLivePeer("Host", deviceId, deviceName || undefined),
    showClientNotice: (message) => showLiveSyncNotice(message, "info", "lan"),
    showError: (message) => core.showErrorPopup(message),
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
    rememberPeer: liveDeviceIdentity.rememberHostPeer,
    persistSession: liveDeviceIdentity.persistSession,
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
    isIntentionallyClosed: liveChannelCloser.isIntentionallyClosed,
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
    closeChannel: liveChannelCloser.close,
    persistSession: liveDeviceIdentity.persistSession,
    clearSession: () => liveSessionStore.clear(),
    setDeferredStatus: setDeferredSyncStatus,
    resetFailedJoinUi: resetFailedLiveJoinUi,
    resetDisconnectedUi: resetDisconnectedLiveSyncUi,
});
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
    rememberHostPeer: liveDeviceIdentity.rememberHostPeer,
    persistSession: liveDeviceIdentity.persistSession,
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
    sendDeviceName: liveDeviceIdentity.sendClientDeviceName,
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
const liveSnapshotBroadcaster = createLiveSnapshotBroadcaster({
    hostState,
    getRole: () => liveRole,
    isApplyingSnapshot: () => core.syncRuntime.liveApplyingSnapshot,
    syncHostPeer: syncLiveHostPeer,
    syncClientPeer: syncLiveClientPeer,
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
    rememberPeer: (deviceId, deviceName) => liveDeviceIdentity.rememberHostPeer(deviceId, deviceName),
    persistSession: liveDeviceIdentity.persistSession,
    renderPeers: renderLiveHostPeers,
    sendDeviceName: liveDeviceIdentity.sendHostDeviceName,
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
    sendDeviceName: liveDeviceIdentity.sendClientDeviceName,
    applyRemotePermissiveDowngrade: () => app.applyRemotePermissiveDowngrade(),
    persistSession: liveDeviceIdentity.persistSession,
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
    createOffer: (session) => serverMediatedPairing?.isHostActive()
        ? serverMediatedPairing.onHostChannelOpened(session)
        : createLiveHostOffer(),
    channelClosed: (session) => serverMediatedPairing?.onHostChannelClosed(session),
    clearKeepAliveState: clearHostKeepAliveState,
    renderPeers: renderLiveHostPeers,
    isIntentionallyClosed: liveChannelCloser.isIntentionallyClosed,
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
    isIntentionallyClosed: liveChannelCloser.isIntentionallyClosed,
    describeHost: (deviceId, deviceName) => describeLivePeer("Host", deviceId, deviceName),
    showNotice: showLiveSyncNotice,
    showError: (error) => core.showErrorPopup(error instanceof Error ? error.message : String(error)),
};
const hostOrchestrationDependencies: HostLiveSyncOrchestrationDependencies = {
    state: hostState,
    setRole: (role) => { liveRole = role; },
    resetClientIdentity: () => { clientState.hostDeviceId = null; },
    persistSession: liveDeviceIdentity.persistSession,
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
    persistSession: liveDeviceIdentity.persistSession,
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
const serverHostOrchestrationDependencies: HostLiveSyncOrchestrationDependencies = {
    ...hostOrchestrationDependencies,
    createPeer: () => new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    }),
    getPairingMethod: () => "manual",
    showOfferReady: () => {
        core.serverSyncStatus.textContent = "Waiting for a guest to join...";
    },
    setStatus: (message, connected) => {
        setLiveSyncStatus(message, connected);
        core.serverSyncStatus.textContent = message;
    },
    applyPairingMethod: async () => {
        if (!serverMediatedPairing) throw new Error("Server-mediated sync has not been initialised.");
        serverMediatedPairing.offerReady(core.liveHostOfferText.value);
    },
};
const serverClientOrchestrationDependencies: ClientLiveSyncOrchestrationDependencies = {
    ...clientOrchestrationDependencies,
    createPeer: () => new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    }),
    getPairingMethod: () => "manual",
    setAnswerReadyMessage: () => {
        core.serverSyncStatus.textContent = "Sending the WebRTC answer to the host...";
    },
    applyPairingMethod: async () => {
        if (!serverMediatedPairing) throw new Error("Server-mediated sync has not been initialised.");
        serverMediatedPairing.sendGuestAnswer(core.liveClientAnswerText.value);
    },
};
serverMediatedPairing = createServerMediatedPairing({
    getPendingHostOffer: () => {
        const sessionId = hostState.pendingOfferSession;
        const signal = core.liveHostOfferText.value;
        return sessionId && signal ? { sessionId, signal } : null;
    },
    createHostOffer: () => createHostLiveSyncOffer(serverHostOrchestrationDependencies),
    acceptHostAnswer: async (signal) => {
        await acceptHostLiveSyncAnswer(decodeLiveSignalPayload(signal));
    },
    joinHostOffer: async (signal) => {
        await joinLiveSyncHostOffer(decodeLiveSignalPayload(signal), serverClientOrchestrationDependencies);
    },
    cancelHostOffer: cancelServerHostOffer,
    setPairingCode: setServerPairingCode,
    setStatus: (message) => {
        core.serverSyncStatus.textContent = message;
    },
    showError: (message) => core.showErrorPopup(message),
});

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

function disconnectLiveSync(): void {
    serverMediatedPairing?.stop();
    liveSessionLifecycle.disconnect();
}

function resetDisconnectedLiveSyncUi(): void {
    livePresentation.resetDisconnectedUi();
    resetServerSyncUi();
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

app.setLiveSyncConnectionCheck(
    () => clientState.channel?.readyState === "open" || getOpenHostChannelCount() > 0,
);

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
    return liveSnapshotBroadcaster.broadcast();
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

function setServerGuestControlsDisabled(disabled: boolean, hint: string): void {
    core.serverSyncGuestControls.disabled = disabled;
    core.serverSyncGuestForm.setAttribute("aria-disabled", String(disabled));
    core.serverSyncGuestHint.textContent = hint;
}

function resetServerSyncUi(): void {
    core.serverSyncHostButton.hidden = false;
    core.serverSyncHostButton.disabled = false;
    core.serverSyncGuestForm.hidden = false;
    core.serverSyncCodeInput.disabled = false;
    setServerGuestControlsDisabled(false, "Enter the code shared by your partner.");
    core.serverSyncCodeInput.value = "";
    updatePairingCodeSlots(core.serverSyncCodeInput);
    core.serverSyncPairingCode.value = "";
    updatePairingCodeSlots(core.serverSyncPairingCode);
    core.serverSyncCodeWrap.hidden = true;
    core.serverSyncDisconnectButton.hidden = true;
    core.serverSyncStatus.textContent = "Choose whether this device is hosting or joining.";
}

function setServerPairingCode(code: string): void {
    core.serverSyncPairingCode.value = code;
    updatePairingCodeSlots(core.serverSyncPairingCode);
    core.serverSyncCodeWrap.hidden = !code;
    core.serverSyncHostButton.hidden = Boolean(code);
    core.serverSyncGuestForm.hidden = false;
    setServerGuestControlsDisabled(
        Boolean(code),
        code
            ? "An invite is active. Disconnect it before joining a different session."
            : "Enter the code shared by your partner.",
    );
    core.serverSyncDisconnectButton.hidden = !code;
}

function cancelServerHostOffer(sessionId: string): void {
    if (hostState.pendingOfferSession === sessionId) hostState.pendingOfferSession = null;
    const channel = hostState.channels.get(sessionId);
    const peer = hostState.peers.get(sessionId);
    if (channel) liveChannelCloser.close(channel);
    peer?.close();
    hostState.channels.delete(sessionId);
    hostState.peers.delete(sessionId);
    hostState.peerSyncStates.delete(sessionId);
    hostState.peerStateAnnouncements.delete(sessionId);
    hostState.peerNamesAnnounced.delete(sessionId);
    hostState.peerDeviceIds.delete(sessionId);
    hostState.peerForcedPermissive.delete(sessionId);
    hostState.forcedPermissiveAcknowledged.delete(sessionId);
    hostState.peerAuthenticatedEvents.delete(sessionId);
    hostState.authChallenges.delete(sessionId);
    hostState.initialSnapshotPending.delete(sessionId);
    hostState.sendSequences.delete(sessionId);
    hostState.receiveSequences.delete(sessionId);
    hostState.acknowledgedSequences.delete(sessionId);
    clearHostKeepAliveState(sessionId);
}

async function openServerSync(): Promise<void> {
    core.syncMethodDialog.close();
    core.serverSyncDialog.showModal();
}

async function startServerSyncHost(): Promise<void> {
    if (!serverMediatedPairing) throw new Error("Server-mediated sync has not been initialised.");
    core.serverSyncHostButton.disabled = true;
    setServerGuestControlsDisabled(true, "Creating your invite code...");
    try {
        await serverMediatedPairing.startHost();
    } catch (error) {
        resetServerSyncUi();
        throw error;
    } finally {
        core.serverSyncHostButton.disabled = false;
    }
}

async function joinServerSyncGuest(code: string): Promise<void> {
    if (!serverMediatedPairing) throw new Error("Server-mediated sync has not been initialised.");
    core.serverSyncHostButton.hidden = true;
    core.serverSyncHostButton.disabled = true;
    core.serverSyncGuestForm.hidden = true;
    core.serverSyncCodeInput.disabled = true;
    setServerGuestControlsDisabled(true, "Connecting to the invite...");
    core.serverSyncDisconnectButton.hidden = false;
    try {
        await serverMediatedPairing.join(code);
        core.serverSyncStatus.textContent = "Authenticated. Waiting for the host's WebRTC offer...";
    } catch (error) {
        resetServerSyncUi();
        throw error;
    }
}

async function copyServerPairingCode(): Promise<void> {
    const code = core.serverSyncPairingCode.value;
    if (!code) throw new Error("There is no server-mediated pairing code to copy.");
    if (!navigator.clipboard?.writeText) {
        core.serverSyncPairingCode.select();
        throw new Error("Clipboard access is unavailable. Select and copy the pairing code manually.");
    }
    try {
        await navigator.clipboard.writeText(code);
        core.serverSyncStatus.textContent = "Pairing code copied.";
    } catch {
        core.serverSyncPairingCode.select();
        throw new Error("Could not copy the pairing code. Select and copy it manually.");
    }
}

bindSyncUi({
    host: liveSyncActions.host,
    join: liveSyncActions.join,
    pairingMethodChanged: liveSyncActions.pairingMethodChanged,
    submitClientOffer: (signal) => handleManualLiveSignal(signal, LiveSyncRole.CLIENT),
    submitHostAnswer: (signal) => handleManualLiveSignal(signal, LiveSyncRole.HOST),
    copyHostOffer: () => liveSignalClipboard.copy(core.liveHostOfferText, "offer"),
    generateManualOffer: () => createLiveHostOffer(),
    copyClientAnswer: () => liveSignalClipboard.copy(core.liveClientAnswerText, "answer"),
    deviceNameChanged: liveSyncActions.deviceNameChanged,
    disconnect: disconnectLiveSync,
    liveIndicatorClicked: liveSyncActions.liveIndicatorClicked,
    peerAction: (action, session) => action === "kick"
        ? kickLiveHostPeer(session)
        : downgradeLiveHostPeer(session),
    regenerateLiveOffer: () => createLiveHostOffer(),
    openSyncMethods: () => core.syncMethodDialog.showModal(),
    chooseSnapshotSync: openQrSnapshotSync,
    chooseLiveSync: openLiveSync,
    chooseServerSync: openServerSync,
    startServerHost: startServerSyncHost,
    joinServerGuest: joinServerSyncGuest,
    copyServerPairingCode,
    disconnectServerSync: disconnectLiveSync,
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
