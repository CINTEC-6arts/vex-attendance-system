import { liveHeartbeatMessage, liveProbeMessage } from "#lib/liveSyncMessage";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";
import type { HostKeepAliveState, HostLiveSyncState } from "#src/sync/live/host/state";

const liveKeepAliveIntervalMs = 30_000;
export const liveKeepAliveTimeoutMs = 60_000;
const liveKeepAliveCheckIntervalMs = 5_000;
const liveKeepAliveProbeTimeoutMs = 15_000;

export type LiveSyncKeepAliveDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    getRole(): LiveSyncRole | null;
    broadcastDeviceCount(force?: boolean): void;
    resendDeferredSnapshots(channel: RTCDataChannel): Promise<void>;
    showError(error: unknown): void;
};

export function createLiveSyncKeepAlive(dependencies: LiveSyncKeepAliveDependencies) {
    const { hostState, clientState } = dependencies;

    function clearHostState(session: string): void {
        const state = hostState.keepAliveStates.get(session);
        if (!state) return;
        if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
        hostState.keepAliveStates.delete(session);
    }

    function recordHostHeartbeat(session: string): void {
        const state = hostState.keepAliveStates.get(session);
        if (!state) return;
        state.lastReceivedAt = Date.now();
        state.probeAttempts = 0;
        if (state.probeTimer !== null) window.clearTimeout(state.probeTimer);
        state.probeTimer = null;
        dependencies.broadcastDeviceCount();
    }

    function sendHostProbe(session: string, state: HostKeepAliveState): void {
        const channel = hostState.channels.get(session);
        if (!channel || channel.readyState !== "open") {
            clearHostState(session);
            return;
        }
        state.probeAttempts += 1;
        channel.send(liveProbeMessage);
        state.probeTimer = window.setTimeout(() => {
            state.probeTimer = null;
            if (channel.readyState !== "open") {
                clearHostState(session);
                return;
            }
            if (state.probeAttempts < 2) {
                sendHostProbe(session, state);
                return;
            }
            clearHostState(session);
            hostState.peers.get(session)?.close();
            channel.close();
        }, liveKeepAliveProbeTimeoutMs);
    }

    function start(): void {
        if (dependencies.getRole() === LiveSyncRole.HOST) {
            if (hostState.keepAliveTimer !== null) return;
            hostState.keepAliveTimer = window.setInterval(() => {
                const now = Date.now();
                hostState.keepAliveStates.forEach((state, session) => {
                    const lastActivityAt = state.lastReceivedAt ?? state.connectedAt;
                    if (state.probeTimer !== null || now - lastActivityAt < liveKeepAliveTimeoutMs) return;
                    sendHostProbe(session, state);
                });
                dependencies.broadcastDeviceCount();
            }, liveKeepAliveCheckIntervalMs);
            return;
        }
        if (clientState.heartbeatTimer !== null) return;
        clientState.heartbeatTimer = window.setInterval(() => {
            const channel = clientState.channel;
            if (channel?.readyState !== "open") return;
            channel.send(liveHeartbeatMessage);
            void dependencies.resendDeferredSnapshots(channel).catch(dependencies.showError);
        }, liveKeepAliveIntervalMs);
    }

    function stop(): void {
        if (clientState.heartbeatTimer !== null) {
            window.clearInterval(clientState.heartbeatTimer);
            clientState.heartbeatTimer = null;
        }
        if (hostState.keepAliveTimer !== null) {
            window.clearInterval(hostState.keepAliveTimer);
            hostState.keepAliveTimer = null;
        }
    }

    return {
        clearHostState,
        recordHostHeartbeat,
        start,
        stop,
    };
}
