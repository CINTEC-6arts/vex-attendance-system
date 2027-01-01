import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { HostLiveSyncState } from "#src/sync/live/host/state";
import { LiveSyncRole, type PersistedHostPeer } from "#src/sync/live/shared/sessionStore";

export type LiveSessionLifecycleDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    persistedHostPeers: Map<string, PersistedHostPeer>;
    getRole(): LiveSyncRole | null;
    setRole(role: LiveSyncRole | null): void;
    stopCamera(): void;
    stopKeepAlive(): void;
    closeChannel(channel: RTCDataChannel): void;
    persistSession(): void;
    clearSession(): void;
    setDeferredStatus(message: string): void;
    resetFailedJoinUi(): void;
    resetDisconnectedUi(): void;
};

export function createLiveSessionLifecycle(dependencies: LiveSessionLifecycleDependencies) {
    const { hostState, clientState, persistedHostPeers } = dependencies;

    function resetFailedJoin(): void {
        if (dependencies.getRole() !== LiveSyncRole.CLIENT || clientState.peer) return;
        dependencies.setRole(null);
        clientState.hostSyncState = null;
        dependencies.setDeferredStatus("");
        clientState.hostDeviceName = null;
        clientState.hostIdentityAnnounced = false;
        clientState.deviceNameSent = false;
        clientState.syncStateAnnouncement = "";
        clientState.authenticatedEvent = null;
        clientState.authChallenge = null;
        clientState.hostDeviceId = null;
        clientState.initialSnapshotPending = false;
        dependencies.persistSession();
        dependencies.resetFailedJoinUi();
    }

    function disconnect(): void {
        dependencies.stopCamera();
        dependencies.stopKeepAlive();
        hostState.keepAliveStates.forEach((state) => {
            if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
        });
        hostState.keepAliveStates.clear();
        hostState.lastBroadcastDeviceCount = null;
        hostState.lastResponsiveSessions.clear();
        clientState.deviceCount = 0;
        if (clientState.channel) dependencies.closeChannel(clientState.channel);
        hostState.channels.forEach(dependencies.closeChannel);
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
        dependencies.setRole(null);
        clientState.initialSnapshotPending = false;
        clientState.awaitingConflictResolution = false;
        dependencies.setDeferredStatus("");
        dependencies.clearSession();
        dependencies.resetDisconnectedUi();
    }

    return {
        resetFailedJoin,
        disconnect,
    };
}
