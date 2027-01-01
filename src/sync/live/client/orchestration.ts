import type { LiveSignalDescription } from "#lib/liveSignal";
import { createLocalWebRtcSignal } from "#src/sync/live/shared/webrtcNegotiation";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

export type ClientLiveSyncOrchestrationDependencies = {
    state: ClientLiveSyncState;
    setRole(role: LiveSyncRole): void;
    persistSession(): void;
    prepareJoinUi(): void;
    updatePairingPresentation(): void;
    createPeer(): RTCPeerConnection;
    bindPeerState(peer: RTCPeerConnection, handler: (peer: RTCPeerConnection) => void): void;
    handlePeerState(peer: RTCPeerConnection): void;
    bindIncomingChannel(peer: RTCPeerConnection, handler: (channel: RTCDataChannel) => void): void;
    bindClientChannel(channel: RTCDataChannel): void;
    getCurrentChannel(): RTCDataChannel | null;
    getPairingMethod(): "qr" | "manual";
    setAnswerSignal(signal: string): void;
    setAnswerReadyMessage(method: "qr" | "manual"): void;
    showNotice(message: string): void;
    applyPairingMethod(): Promise<void>;
    clearFailedAnswer(): void;
};

export async function joinLiveSyncHostOffer(
    payload: LiveSignalDescription,
    dependencies: ClientLiveSyncOrchestrationDependencies,
): Promise<void> {
    if (payload.type !== "offer") throw new Error("Paste or scan a host offer.");
    const { state } = dependencies;
    state.hostSyncState = null;
    state.hostDeviceName = null;
    state.hostIdentityAnnounced = false;
    state.syncStateAnnouncement = "";
    state.deviceNameSent = false;
    state.authenticatedEvent = null;
    state.authChallenge = null;
    state.sendSequence = 0;
    state.receiveSequence = 0;
    state.acknowledgedSequence = 0;
    state.deferredHostCounts.clear();
    dependencies.setRole(LiveSyncRole.CLIENT);
    state.hostDeviceId = null;
    state.deviceCount = 0;
    dependencies.persistSession();
    dependencies.prepareJoinUi();
    const previousChannel = state.channel;
    state.channel = null;
    previousChannel?.close();
    const previousPeer = state.peer;
    state.peer = null;
    previousPeer?.close();
    const peer = dependencies.createPeer();
    state.peer = peer;
    dependencies.bindPeerState(peer, dependencies.handlePeerState);
    dependencies.bindIncomingChannel(peer, dependencies.bindClientChannel);
    try {
        await peer.setRemoteDescription({ type: payload.type, sdp: payload.sdp });
        if (state.peer !== peer) return;
        const answerSignal = await createLocalWebRtcSignal(peer, "answer");
        if (state.peer !== peer) return;
        dependencies.setAnswerSignal(answerSignal);
        dependencies.updatePairingPresentation();
        const method = dependencies.getPairingMethod();
        dependencies.setAnswerReadyMessage(method);
        dependencies.showNotice(method === "qr"
            ? "Host offer scanned successfully. Show this answer QR to the host."
            : "Host offer accepted. Copy this answer to the host.");
        await dependencies.applyPairingMethod();
    } catch (joinError) {
        if (state.peer === peer) {
            state.peer = null;
            const failedChannel = dependencies.getCurrentChannel();
            state.channel = null;
            failedChannel?.close();
            peer.close();
            dependencies.clearFailedAnswer();
            dependencies.persistSession();
            dependencies.updatePairingPresentation();
        }
        throw joinError;
    }
}
