import { liveForcePermissiveMessage, parseLiveSyncMessage } from "#lib/liveSyncMessage";
import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { HostLiveSyncState } from "#src/sync/live/host/state";
import type { PersistedHostPeer } from "#src/sync/live/shared/sessionStore";
import { bindWebRtcDataChannelEvent } from "#src/sync/live/shared/webrtcTransport";

export type HostLiveSyncMessageDependencies = {
    state: HostLiveSyncState;
    persistedPeers: Map<string, PersistedHostPeer>;
    getSyncAccess(): { eventId: string | null; accessLevel: string | null; proofRequired: boolean };
    handleAuthMessage(session: string, channel: RTCDataChannel, message: string): Promise<boolean>;
    syncPeer(session: string): Promise<void>;
    parsePeerSyncState(message: string): LivePeerSyncState;
    rememberPeer(deviceId: string, deviceName?: string): PersistedHostPeer;
    persistSession(): void;
    renderPeers(): void;
    sendDeviceName(session: string, channel: RTCDataChannel): void;
    describePeer(deviceId: string, deviceName?: string): string;
    showNotice(message: string, type: "info" | "warning", icon: string): void;
    recordKeepAlive(session: string): void;
    showError(error: unknown): void;
    countDeferredSnapshots(eventId: string): Promise<number>;
    broadcastDeferredQueueStatus(eventId: string, pendingCount: number): void;
    handleDeferredSnapshot(
        session: string,
        channel: RTCDataChannel,
        envelope: string,
    ): Promise<void>;
    queueSnapshot(
        payload: string,
        remoteState: LivePeerSyncState | undefined,
        isCurrent: () => boolean,
        session: string,
        channel: RTCDataChannel,
    ): void;
};

export type HostLiveSyncChannelDependencies = {
    state: HostLiveSyncState;
    messageDependencies: HostLiveSyncMessageDependencies;
    getOpenChannelCount(): number;
    setStatus(message: string, connected?: boolean): void;
    broadcastDeviceCount(force?: boolean): void;
    startKeepAlive(): void;
    stopKeepAlive(): void;
    broadcastSnapshot(): Promise<void>;
    createOffer(session: string): Promise<void>;
    channelClosed?(session: string): void;
    clearKeepAliveState(session: string): void;
    renderPeers(): void;
    isIntentionallyClosed(channel: RTCDataChannel): boolean;
    describeClient(deviceId: string | undefined, deviceName?: string): string;
    showNotice(message: string, type: "info" | "warning", icon: string): void;
    showError(error: unknown): void;
};

export function bindHostLiveSyncChannel(
    session: string,
    channel: RTCDataChannel,
    dependencies: HostLiveSyncChannelDependencies,
): void {
    const { state } = dependencies;
    let channelWasConnected = false;
    state.channels.set(session, channel);
    bindWebRtcDataChannelEvent(channel, "open", () => {
        channelWasConnected = true;
        state.sendSequences.set(session, 0);
        state.receiveSequences.set(session, 0);
        state.acknowledgedSequences.set(session, 0);
        state.keepAliveStates.set(session, {
            connectedAt: Date.now(),
            lastReceivedAt: null,
            probeAttempts: 0,
            probeTimer: null,
        });
        const connectedClientCount = dependencies.getOpenChannelCount();
        dependencies.setStatus(
            `Live host: ${connectedClientCount} device${connectedClientCount === 1 ? "" : "s"} connected`,
            true,
        );
        dependencies.broadcastDeviceCount(true);
        state.initialSnapshotPending.add(session);
        dependencies.startKeepAlive();
        void dependencies.broadcastSnapshot().catch(dependencies.showError);
        void dependencies.createOffer(session).catch(dependencies.showError);
    });
    bindWebRtcDataChannelEvent(channel, "close", () => {
        const deviceId = state.peerDeviceIds.get(session);
        const deviceName = deviceId ? dependencies.messageDependencies.persistedPeers.get(deviceId)?.deviceName : undefined;
        state.channels.delete(session);
        state.peers.delete(session);
        state.peerSyncStates.delete(session);
        state.peerStateAnnouncements.delete(session);
        state.peerDeviceIds.delete(session);
        state.peerNamesAnnounced.delete(session);
        state.peerForcedPermissive.delete(session);
        state.forcedPermissiveAcknowledged.delete(session);
        state.peerAuthenticatedEvents.delete(session);
        state.authChallenges.delete(session);
        state.initialSnapshotPending.delete(session);
        state.sendSequences.delete(session);
        state.receiveSequences.delete(session);
        state.acknowledgedSequences.delete(session);
        if (state.pendingOfferSession === session) state.pendingOfferSession = null;
        dependencies.clearKeepAliveState(session);
        dependencies.broadcastDeviceCount(true);
        dependencies.renderPeers();
        dependencies.channelClosed?.(session);
        if (!dependencies.getOpenChannelCount()) dependencies.stopKeepAlive();
        if (channelWasConnected && !dependencies.isIntentionallyClosed(channel)) {
            dependencies.showNotice(
                `${dependencies.describeClient(deviceId, deviceName)} disconnected from live sync.`,
                "warning",
                "link_off",
            );
        }
    });
    bindWebRtcDataChannelEvent(channel, "message", (message) => {
        handleHostLiveSyncMessage(session, channel, message, dependencies.messageDependencies);
    });
}

export function handleHostLiveSyncMessage(
    session: string,
    channel: RTCDataChannel,
    message: string,
    dependencies: HostLiveSyncMessageDependencies,
): void {
    const { state, persistedPeers } = dependencies;
    const parsedMessage = parseLiveSyncMessage(message);
    if (parsedMessage.type === "auth") {
        void dependencies.handleAuthMessage(session, channel, message).catch(dependencies.showError);
        return;
    }
    if (parsedMessage.type === "resync-request") {
        void dependencies.syncPeer(session).catch(dependencies.showError);
        return;
    }
    if (parsedMessage.type === "ack") {
        const sequence = Number(parsedMessage.sequence);
        if (Number.isSafeInteger(sequence) && sequence > 0
            && sequence <= (state.sendSequences.get(session) || 0)) {
            state.acknowledgedSequences.set(
                session,
                Math.max(state.acknowledgedSequences.get(session) || 0, sequence),
            );
        }
        return;
    }
    if (parsedMessage.type === "device-name") {
        const deviceName = parsedMessage.name.trim();
        const deviceId = state.peerDeviceIds.get(session);
        if (!deviceId || !deviceName || deviceName.length > 40) {
            dependencies.showError("The connected device sent an invalid device name.");
            return;
        }
        const previousName = persistedPeers.get(deviceId)?.deviceName;
        dependencies.rememberPeer(deviceId, deviceName);
        state.peerNamesAnnounced.add(session);
        dependencies.sendDeviceName(session, channel);
        dependencies.renderPeers();
        if (previousName !== deviceName) {
            dependencies.showNotice(
                previousName
                    ? `${dependencies.describePeer(deviceId, deviceName)} updated its name.`
                    : `${dependencies.describePeer(deviceId, deviceName)} connected to live sync.`,
                "info",
                "person",
            );
        }
        return;
    }
    if (parsedMessage.type === "sync-state") {
        try {
            const remoteState = dependencies.parsePeerSyncState(parsedMessage.message);
            const previousDeviceId = state.peerDeviceIds.get(session);
            if (previousDeviceId && previousDeviceId !== remoteState.deviceId) {
                state.peerAuthenticatedEvents.delete(session);
                state.authChallenges.delete(session);
                state.forcedPermissiveAcknowledged.delete(session);
                state.peerNamesAnnounced.delete(session);
            }
            state.peerSyncStates.set(session, remoteState);
            state.peerDeviceIds.set(session, remoteState.deviceId);
            const persistedPeer = dependencies.rememberPeer(remoteState.deviceId);
            if (remoteState.eventId) {
                void dependencies.countDeferredSnapshots(remoteState.eventId)
                    .then((pendingCount) =>
                        dependencies.broadcastDeferredQueueStatus(remoteState.eventId || "", pendingCount),
                    )
                    .catch(dependencies.showError);
            }
            state.peerForcedPermissive.set(session, persistedPeer.forcedPermissive);
            const access = dependencies.getSyncAccess();
            if (persistedPeer.forcedPermissive
                && remoteState.eventId === access.eventId
                && remoteState.accessLevel === "permissive") {
                state.forcedPermissiveAcknowledged.add(session);
            }
            const canReauthWithoutProof = persistedPeer.forcedPermissive
                && state.forcedPermissiveAcknowledged.has(session)
                && remoteState.eventId === access.eventId
                && remoteState.accessLevel === "confidential"
                && !remoteState.proofRequired
                && !access.proofRequired
                && access.accessLevel === "confidential";
            if (canReauthWithoutProof) {
                persistedPeer.forcedPermissive = false;
                persistedPeers.set(remoteState.deviceId, persistedPeer);
                state.peerForcedPermissive.set(session, false);
                state.forcedPermissiveAcknowledged.delete(session);
                dependencies.persistSession();
            } else if (persistedPeer.forcedPermissive
                && !state.forcedPermissiveAcknowledged.has(session)
                && channel.readyState === "open") {
                channel.send(liveForcePermissiveMessage);
            }
            dependencies.renderPeers();
            void dependencies.syncPeer(session).catch(dependencies.showError);
        } catch (syncError) {
            dependencies.showError(syncError);
        }
        return;
    }
    if (parsedMessage.type === "heartbeat" || parsedMessage.type === "pong") {
        dependencies.recordKeepAlive(session);
        return;
    }
    if (parsedMessage.type === "keepalive" || parsedMessage.type === "probe") return;
    if (parsedMessage.type === "deferred-snapshot") {
        void dependencies.handleDeferredSnapshot(session, channel, parsedMessage.envelope)
            .catch(dependencies.showError);
        return;
    }
    if (parsedMessage.type !== "snapshot") return;
    const remoteState = state.peerSyncStates.get(session);
    dependencies.queueSnapshot(
        parsedMessage.payload,
        remoteState,
        () => state.channels.get(session) === channel
            && state.peerSyncStates.get(session) === remoteState,
        session,
        channel,
    );
}
