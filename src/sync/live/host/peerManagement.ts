import { countRecentLiveSyncHeartbeats } from "#lib/liveSyncPresence";
import { liveDeviceCountPrefix, liveForcePermissiveMessage } from "#lib/liveSyncMessage";
import type { HostLiveSyncState } from "#src/sync/live/host/state";
import { liveKeepAliveTimeoutMs } from "#src/sync/live/shared/keepAlive";
import type { PersistedHostPeer } from "#src/sync/live/shared/sessionStore";

export type HostPeerManagementDependencies = {
    state: HostLiveSyncState;
    persistedPeers: Map<string, PersistedHostPeer>;
    isHost(): boolean;
    rememberPeer(deviceId: string): PersistedHostPeer;
    persistSession(): void;
    describePeer(role: "Host" | "Client", deviceId: string | null | undefined, deviceName?: string | null): string;
    confirmDisconnect(message: string): Promise<boolean>;
    liveHostPeerPanel: HTMLElement;
    liveHostPeerList: HTMLElement;
    setStatus(message: string, connected?: boolean): void;
    setIndicator(active: boolean, detail: string, deviceCount?: number): void;
};

export function createHostPeerManagement(dependencies: HostPeerManagementDependencies) {
    const { state, persistedPeers } = dependencies;

    function renderPeers(): void {
        dependencies.liveHostPeerPanel.hidden = !dependencies.isHost();
        dependencies.liveHostPeerList.replaceChildren();
        if (!dependencies.isHost()) return;

        const peers = new Map(persistedPeers);
        state.peerDeviceIds.forEach((deviceId) => {
            if (!peers.has(deviceId)) peers.set(deviceId, { deviceId, forcedPermissive: false });
        });
        if (!peers.size) {
            const empty = document.createElement("li");
            empty.className = "live-host-peer-state";
            empty.textContent = "No clients have paired with this host yet.";
            dependencies.liveHostPeerList.append(empty);
            return;
        }

        peers.forEach((peer, deviceId) => {
            const session = [...state.peerDeviceIds.entries()]
                .find(([, activeDeviceId]) => activeDeviceId === deviceId)?.[0];
            const channel = session ? state.channels.get(session) : null;
            const connected = channel?.readyState === "open";
            const keepAlive = session ? state.keepAliveStates.get(session) : null;
            const responsive = connected
                && keepAlive?.lastReceivedAt !== null
                && keepAlive?.lastReceivedAt !== undefined
                && Date.now() - keepAlive.lastReceivedAt < liveKeepAliveTimeoutMs;
            const syncState = session ? state.peerSyncStates.get(session) : null;
            const row = document.createElement("li");
            row.className = "live-host-peer-row";
            const info = document.createElement("div");
            info.className = "live-host-peer-info";
            const label = document.createElement("strong");
            label.textContent = dependencies.describePeer("Client", deviceId, peer.deviceName);
            const connectionState = document.createElement("span");
            connectionState.className = "live-host-peer-state";
            const access = peer.forcedPermissive
                ? "Permissive until password is re-entered"
                : syncState?.accessLevel || "Waiting for event access";
            const connectionStatus = responsive
                ? "Connected"
                : connected
                    ? keepAlive?.lastReceivedAt === null ? "Waiting for heartbeat" : "No recent heartbeat"
                    : "Needs to re-pair";
            connectionState.textContent = `${connectionStatus} · ${access}`;
            info.append(label, connectionState);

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
            dependencies.liveHostPeerList.append(row);
        });
    }

    async function kickPeer(session: string): Promise<void> {
        const channel = state.channels.get(session);
        if (!channel || channel.readyState !== "open") return;
        const deviceId = state.peerDeviceIds.get(session) || "unknown";
        const confirmed = await dependencies.confirmDisconnect(
            `Disconnect ${dependencies.describePeer(
                "Client",
                deviceId,
                persistedPeers.get(deviceId)?.deviceName,
            )}? It can reconnect after a fresh pairing.`,
        );
        if (!confirmed) return;
        state.peers.get(session)?.close();
        channel.close();
    }

    function downgradePeer(session: string): void {
        const channel = state.channels.get(session);
        const deviceId = state.peerDeviceIds.get(session);
        if (!channel || channel.readyState !== "open" || !deviceId) return;
        const peer = dependencies.rememberPeer(deviceId);
        peer.forcedPermissive = true;
        persistedPeers.set(deviceId, peer);
        dependencies.persistSession();
        state.peerForcedPermissive.set(session, true);
        state.forcedPermissiveAcknowledged.delete(session);
        state.peerAuthenticatedEvents.delete(session);
        state.authChallenges.delete(session);
        channel.send(liveForcePermissiveMessage);
        renderPeers();
    }

    function getConnectedClientCount(now: number = Date.now()): number {
        const heartbeats = [...state.keepAliveStates.entries()]
            .filter(([session]) => state.channels.get(session)?.readyState === "open")
            .map(([, keepAlive]) => keepAlive.lastReceivedAt);
        return countRecentLiveSyncHeartbeats(heartbeats, now, liveKeepAliveTimeoutMs);
    }

    function broadcastDeviceCount(force: boolean = false): void {
        if (!dependencies.isHost()) return;
        const now = Date.now();
        const connectedClientCount = getConnectedClientCount(now);
        const openHeartbeatStates = [...state.keepAliveStates.entries()]
            .filter(([session]) => state.channels.get(session)?.readyState === "open");
        const responsiveSessions = new Set(openHeartbeatStates
            .filter(([, keepAlive]) => countRecentLiveSyncHeartbeats(
                [keepAlive.lastReceivedAt],
                now,
                liveKeepAliveTimeoutMs,
            ) === 1)
            .map(([session]) => session));
        const presenceChanged = responsiveSessions.size !== state.lastResponsiveSessions.size
            || [...responsiveSessions].some((session) => !state.lastResponsiveSessions.has(session));
        if (presenceChanged) {
            state.lastResponsiveSessions = responsiveSessions;
            renderPeers();
        }
        const deviceCount = connectedClientCount + 1;
        if (!connectedClientCount) {
            dependencies.setStatus("Live sync disconnected");
            dependencies.setIndicator(false, "Live sync inactive");
        } else {
            const status = `Live host: ${connectedClientCount} client${connectedClientCount === 1 ? "" : "s"} connected`;
            dependencies.setStatus(status, true);
            dependencies.setIndicator(
                true,
                `${deviceCount} device${deviceCount === 1 ? "" : "s"} connected`,
                deviceCount,
            );
        }
        if (!force && state.lastBroadcastDeviceCount === deviceCount) return;
        state.lastBroadcastDeviceCount = deviceCount;
        state.channels.forEach((channel) => {
            if (channel.readyState === "open") channel.send(liveDeviceCountPrefix + deviceCount);
        });
    }

    return {
        renderPeers,
        kickPeer,
        downgradePeer,
        broadcastDeviceCount,
    };
}
