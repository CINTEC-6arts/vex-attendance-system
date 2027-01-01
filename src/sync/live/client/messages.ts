import { liveHeartbeatMessage, livePongMessage, parseLiveSyncMessage } from "#lib/liveSyncMessage";
import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import { bindWebRtcDataChannelEvent } from "#src/sync/live/shared/webrtcTransport";

export type ClientLiveSyncMessageDependencies = {
    state: ClientLiveSyncState;
    handleAuthMessage(channel: RTCDataChannel, message: string): Promise<boolean>;
    syncPeer(): Promise<void>;
    sendDeviceName(channel: RTCDataChannel): void;
    applyRemotePermissiveDowngrade(): boolean;
    persistSession(): void;
    setStatus(message: string, connected?: boolean): void;
    setIndicator(active: boolean, detail: string, deviceCount?: number): void;
    showNotice(message: string, type: "info" | "warning", icon: string): void;
    describeHost(deviceId: string | null | undefined, deviceName?: string | null): string;
    parsePeerSyncState(message: string): LivePeerSyncState;
    resendDeferredSnapshots(channel: RTCDataChannel): Promise<void>;
    handleDeferredSnapshotAck(payload: string): Promise<void>;
    handleDeferredQueueStatus(payload: string): Promise<void>;
    showError(error: unknown): void;
    queueSnapshot(
        payload: string,
        remoteState: LivePeerSyncState | undefined,
        isCurrent: () => boolean,
        channel: RTCDataChannel,
    ): void;
};

export type ClientLiveSyncChannelDependencies = {
    state: ClientLiveSyncState;
    messageDependencies: ClientLiveSyncMessageDependencies;
    setStatus(message: string, connected?: boolean): void;
    setIndicator(active: boolean, detail: string, deviceCount?: number): void;
    startKeepAlive(): void;
    stopKeepAlive(): void;
    broadcastSnapshot(): Promise<void>;
    isIntentionallyClosed(channel: RTCDataChannel): boolean;
    describeHost(deviceId: string | null | undefined, deviceName?: string | null): string;
    showNotice(message: string, type: "info" | "warning", icon: string): void;
    showError(error: unknown): void;
};

export function bindClientLiveSyncChannel(
    channel: RTCDataChannel,
    dependencies: ClientLiveSyncChannelDependencies,
): void {
    const { state } = dependencies;
    let channelWasConnected = false;
    state.deviceNameSent = false;
    state.channel = channel;
    bindWebRtcDataChannelEvent(channel, "open", () => {
        if (state.channel !== channel) return;
        channelWasConnected = true;
        dependencies.setStatus("Connected to live host", true);
        state.deviceCount = 2;
        dependencies.setIndicator(true, "2 devices connected", state.deviceCount);
        channel.send(liveHeartbeatMessage);
        state.initialSnapshotPending = true;
        dependencies.startKeepAlive();
        void dependencies.broadcastSnapshot().catch(dependencies.showError);
    });
    bindWebRtcDataChannelEvent(channel, "close", () => {
        if (state.channel !== channel) return;
        const disconnectedHostId = state.hostSyncState?.deviceId || state.hostDeviceId;
        const disconnectedHostName = state.hostDeviceName;
        state.channel = null;
        state.hostSyncState = null;
        state.hostDeviceName = null;
        state.hostIdentityAnnounced = false;
        state.syncStateAnnouncement = "";
        state.authenticatedEvent = null;
        state.authChallenge = null;
        state.sendSequence = 0;
        state.receiveSequence = 0;
        state.acknowledgedSequence = 0;
        state.initialSnapshotPending = false;
        state.deviceCount = 0;
        dependencies.setStatus("Live sync disconnected");
        dependencies.setIndicator(false, "Live sync inactive");
        dependencies.stopKeepAlive();
        if (channelWasConnected && !dependencies.isIntentionallyClosed(channel)) {
            dependencies.showNotice(
                `Disconnected from ${dependencies.describeHost(disconnectedHostId, disconnectedHostName)}.`,
                "warning",
                "link_off",
            );
        }
    });
    bindWebRtcDataChannelEvent(channel, "message", (message) => {
        handleClientLiveSyncMessage(channel, message, dependencies.messageDependencies);
    });
}

export function handleClientLiveSyncMessage(
    channel: RTCDataChannel,
    message: string,
    dependencies: ClientLiveSyncMessageDependencies,
): void {
    const { state } = dependencies;
    if (state.channel !== channel) return;
    const parsedMessage = parseLiveSyncMessage(message);
    if (parsedMessage.type === "auth") {
        void dependencies.handleAuthMessage(channel, message).catch(dependencies.showError);
        return;
    }
    if (parsedMessage.type === "resync-request") {
        void dependencies.syncPeer().catch(dependencies.showError);
        return;
    }
    if (parsedMessage.type === "ack") {
        const sequence = Number(parsedMessage.sequence);
        if (Number.isSafeInteger(sequence) && sequence > 0 && sequence <= state.sendSequence) {
            state.acknowledgedSequence = Math.max(state.acknowledgedSequence, sequence);
            dependencies.sendDeviceName(channel);
        }
        return;
    }
    if (parsedMessage.type === "force-permissive") {
        state.authenticatedEvent = null;
        state.authChallenge = null;
        const shouldNotify = dependencies.applyRemotePermissiveDowngrade();
        dependencies.persistSession();
        dependencies.setStatus("Host moved this device to permissive sync");
        if (shouldNotify) {
            dependencies.showNotice(
                `${dependencies.describeHost(state.hostDeviceId, state.hostDeviceName)} moved this device to permissive sync. Re-enter confidential access to restore full sync.`,
                "warning",
                "lock",
            );
        }
        return;
    }
    if (parsedMessage.type === "probe") {
        if (channel.readyState === "open") channel.send(livePongMessage);
        return;
    }
    if (parsedMessage.type === "heartbeat" || parsedMessage.type === "pong"
        || parsedMessage.type === "keepalive") return;
    if (parsedMessage.type === "deferred-ack") {
        void dependencies.handleDeferredSnapshotAck(parsedMessage.payload).catch(dependencies.showError);
        return;
    }
    if (parsedMessage.type === "deferred-status") {
        void dependencies.handleDeferredQueueStatus(parsedMessage.payload).catch(dependencies.showError);
        return;
    }
    if (parsedMessage.type === "device-name") {
        const deviceName = parsedMessage.name.trim();
        if (!deviceName || deviceName.length > 40) {
            dependencies.showError("The live-sync host sent an invalid device name.");
            return;
        }
        state.hostDeviceName = deviceName;
        const hostDeviceId = state.hostSyncState?.deviceId || state.hostDeviceId;
        if (hostDeviceId) {
            const hostDescription = dependencies.describeHost(hostDeviceId, deviceName);
            dependencies.setStatus(`Connected to ${hostDescription}`, true);
            dependencies.setIndicator(
                true,
                `${state.deviceCount} device${state.deviceCount === 1 ? "" : "s"} connected`,
                state.deviceCount,
            );
            if (!state.hostIdentityAnnounced) {
                state.hostIdentityAnnounced = true;
                dependencies.showNotice(`Connected to ${hostDescription}.`, "info", "lan");
            }
        }
        return;
    }
    if (parsedMessage.type === "sync-state") {
        try {
            const remoteState = dependencies.parsePeerSyncState(parsedMessage.message);
            const changedHost = state.hostSyncState?.deviceId !== remoteState.deviceId
                || state.hostSyncState?.sessionId !== remoteState.sessionId
                || state.hostSyncState?.eventId !== remoteState.eventId;
            state.hostSyncState = remoteState;
            state.hostDeviceId = remoteState.deviceId;
            if (changedHost) {
                state.hostDeviceName = null;
                state.hostIdentityAnnounced = false;
                state.authenticatedEvent = null;
                state.authChallenge = null;
            }
            dependencies.persistSession();
            const syncTask = changedHost
                ? dependencies.resendDeferredSnapshots(channel).then(() => dependencies.syncPeer())
                : dependencies.syncPeer();
            void syncTask.catch(dependencies.showError);
        } catch (syncError) {
            dependencies.showError(syncError);
        }
        return;
    }
    if (parsedMessage.type === "device-count") {
        const count = Number.parseInt(parsedMessage.count, 10);
        if (Number.isSafeInteger(count) && count >= 1) {
            state.deviceCount = count;
            dependencies.setIndicator(
                true,
                `${count} device${count === 1 ? "" : "s"} connected`,
                count,
            );
        }
        return;
    }
    if (parsedMessage.type !== "snapshot") return;
    const remoteState = state.hostSyncState;
    dependencies.queueSnapshot(
        parsedMessage.payload,
        remoteState || undefined,
        () => state.channel === channel && state.hostSyncState === remoteState,
        channel,
    );
}
