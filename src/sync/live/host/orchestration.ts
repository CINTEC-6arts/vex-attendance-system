import type { HostLiveSyncState } from "#src/sync/live/host/state";
import type { LiveSignalDescription } from "#lib/liveSignal";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

export type HostLiveSyncOrchestrationDependencies = {
    state: HostLiveSyncState;
    setRole(role: LiveSyncRole): void;
    resetClientIdentity(): void;
    persistSession(): void;
    setIndicator(active: boolean, detail: string): void;
    prepareOfferUi(): void;
    createPeer(): RTCPeerConnection;
    bindPeerState(peer: RTCPeerConnection, handler: (peer: RTCPeerConnection) => void): void;
    handlePeerState(peer: RTCPeerConnection): void;
    bindChannel(session: string, channel: RTCDataChannel): void;
    createOffer(peer: RTCPeerConnection): Promise<string>;
    setOfferSignal(signal: string): void;
    updatePairingPresentation(): void;
    getOpenChannelCount(): number;
    getPairingMethod(): "qr" | "manual";
    showOfferReady(connectedDevices: number, method: "qr" | "manual"): void;
    setStatus(message: string, connected: boolean): void;
    applyPairingMethod(): Promise<void>;
    clearKeepAliveState(session: string): void;
    stopKeepAlive(): void;
};

export type HostLiveSyncAnswerDependencies = {
    state: HostLiveSyncState;
    getRole(): LiveSyncRole | null;
    setMessage(message: string): void;
    showNotice(message: string): void;
};

export function createHostLiveSyncAnswerHandler(dependencies: HostLiveSyncAnswerDependencies) {
    return async function acceptAnswer(payload: LiveSignalDescription): Promise<void> {
        if (dependencies.getRole() !== LiveSyncRole.HOST) {
            throw new Error("This device is not hosting live sync.");
        }
        if (payload.type !== "answer") throw new Error("Paste or scan a guest answer.");
        const session = dependencies.state.pendingOfferSession;
        if (!session) throw new Error("Create an offer before applying its answer.");
        const peer = dependencies.state.peers.get(session);
        if (!peer) throw new Error("The current WebRTC offer is no longer active. Generate a new offer.");
        await peer.setRemoteDescription({ type: payload.type, sdp: payload.sdp });
        dependencies.state.pendingOfferSession = null;
        dependencies.setMessage("Connecting live-sync device...");
        dependencies.showNotice("Answer received. Connecting to the live device...");
    };
}

export async function createHostLiveSyncOffer(
    dependencies: HostLiveSyncOrchestrationDependencies,
): Promise<void> {
    const { state } = dependencies;
    if (state.pendingOfferSession) {
        const previousSession = state.pendingOfferSession;
        state.pendingOfferSession = null;
        const previousChannel = state.channels.get(previousSession);
        const previousPeer = state.peers.get(previousSession);
        state.channels.delete(previousSession);
        state.peers.delete(previousSession);
        state.peerSyncStates.delete(previousSession);
        state.peerStateAnnouncements.delete(previousSession);
        state.peerNamesAnnounced.delete(previousSession);
        dependencies.clearKeepAliveState(previousSession);
        previousChannel?.close();
        previousPeer?.close();
    }
    dependencies.setRole(LiveSyncRole.HOST);
    state.lastBroadcastDeviceCount = null;
    state.lastResponsiveSessions.clear();
    dependencies.resetClientIdentity();
    dependencies.persistSession();
    dependencies.setIndicator(false, "Live sync disconnected");
    dependencies.prepareOfferUi();
    const peer = dependencies.createPeer();
    dependencies.bindPeerState(peer, dependencies.handlePeerState);
    const session = crypto.randomUUID();
    state.pendingOfferSession = session;
    const channel = peer.createDataChannel("attendance");
    dependencies.bindChannel(session, channel);
    state.peers.set(session, peer);
    dependencies.bindPeerState(peer, () => {
        if (peer.connectionState === "failed" || peer.connectionState === "closed") {
            state.peers.delete(session);
            state.peerSyncStates.delete(session);
            state.peerStateAnnouncements.delete(session);
            if (state.pendingOfferSession === session) state.pendingOfferSession = null;
            dependencies.clearKeepAliveState(session);
            if (channel.readyState === "open" || channel.readyState === "connecting") channel.close();
            if (!dependencies.getOpenChannelCount()) dependencies.stopKeepAlive();
        }
    });
    try {
        const offerSignal = await dependencies.createOffer(peer);
        dependencies.setOfferSignal(offerSignal);
        dependencies.updatePairingPresentation();
        const connectedDevices = dependencies.getOpenChannelCount();
        dependencies.showOfferReady(connectedDevices, dependencies.getPairingMethod());
        dependencies.setStatus(
            connectedDevices
                ? `Live host: ${connectedDevices} device${connectedDevices === 1 ? "" : "s"} connected`
                : "Live host offer ready",
            connectedDevices > 0,
        );
        await dependencies.applyPairingMethod();
    } catch (offerError) {
        if (state.pendingOfferSession === session) state.pendingOfferSession = null;
        state.channels.delete(session);
        state.peers.delete(session);
        state.peerSyncStates.delete(session);
        state.peerStateAnnouncements.delete(session);
        channel.close();
        peer.close();
        throw offerError;
    }
}
