import {
    createLiveSyncProof,
    parseLiveAuthMessage,
    verifyLiveSyncProof,
    type LiveAuthMessage,
} from "#lib/liveSyncAuth";
import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { AccessLevel } from "#lib/syncTypes";
import {
    liveAuthChallengePrefix,
    liveAuthResponsePrefix,
} from "#lib/liveSyncMessage";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { HostLiveSyncState } from "#src/sync/live/host/state";
import type { PersistedHostPeer } from "#src/sync/live/shared/sessionStore";

export type LiveSyncAuthState = {
    eventId: string | null;
    accessLevel: AccessLevel | null;
    proofKey: CryptoKey | null;
    proofRequired: boolean;
};

export type LiveSyncAuthenticationDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    persistedHostPeers: Map<string, PersistedHostPeer>;
    getLocalAuthState(): LiveSyncAuthState;
    rememberHostPeer(deviceId: string): PersistedHostPeer;
    persistSession(): void;
    renderHostPeers(): void;
    syncHostPeer(session: string): Promise<void>;
    syncClientPeer(): Promise<void>;
};

export function createLiveSyncAuthentication(dependencies: LiveSyncAuthenticationDependencies) {
    const { hostState, clientState } = dependencies;

    function createChallenge(eventId: string, sessionId: string): LiveAuthMessage {
        const bytes = crypto.getRandomValues(new Uint8Array(24));
        let binary = "";
        bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
        const challenge = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        return { eventId, sessionId, challenge };
    }

    function peerRequiresProof(local: LivePeerSyncState, remote: LivePeerSyncState): boolean {
        return local.accessLevel === "confidential"
            && remote.accessLevel === "confidential"
            && local.eventId !== null
            && local.eventId === remote.eventId
            && (local.proofRequired || remote.proofRequired);
    }

    async function sendClientAuthChallenge(): Promise<void> {
        const channel = clientState.channel;
        const remoteState = clientState.hostSyncState;
        const sessionId = remoteState?.sessionId;
        const eventId = remoteState?.eventId;
        const local = dependencies.getLocalAuthState();
        if (!channel || channel.readyState !== "open" || !sessionId || !eventId
            || local.accessLevel !== "confidential" || !local.proofKey
            || !remoteState?.proofRequired || !local.proofRequired
            || clientState.authenticatedEvent === eventId) return;
        if (clientState.authChallenge?.eventId === eventId
            && clientState.authChallenge.sessionId === sessionId) return;
        const challenge = createChallenge(eventId, sessionId);
        clientState.authChallenge = challenge;
        channel.send(liveAuthChallengePrefix + JSON.stringify(challenge));
    }

    async function answerChallenge(
        channel: RTCDataChannel,
        challenge: LiveAuthMessage,
        isCurrent: () => boolean,
    ): Promise<void> {
        const local = dependencies.getLocalAuthState();
        if (!local.proofKey || !local.proofRequired
            || local.accessLevel !== "confidential"
            || local.eventId !== challenge.eventId
            || channel.readyState !== "open") return;
        const key = local.proofKey;
        const proof = await createLiveSyncProof(
            key,
            challenge.eventId,
            challenge.sessionId,
            challenge.challenge,
        );
        const current = dependencies.getLocalAuthState();
        if (!isCurrent() || channel.readyState !== "open"
            || current.proofKey !== key
            || !current.proofRequired
            || current.accessLevel !== "confidential") return;
        channel.send(liveAuthResponsePrefix + JSON.stringify({ ...challenge, proof }));
    }

    async function handleHostAuthMessage(
        session: string,
        channel: RTCDataChannel,
        message: string,
    ): Promise<boolean> {
        if (message.startsWith(liveAuthChallengePrefix)) {
            const challenge = parseLiveAuthMessage(message.slice(liveAuthChallengePrefix.length));
            if (challenge.sessionId !== session) return true;
            await answerChallenge(
                channel,
                challenge,
                () => hostState.channels.get(session) === channel,
            );
            return true;
        }
        if (!message.startsWith(liveAuthResponsePrefix)) return false;
        const response = parseLiveAuthMessage(message.slice(liveAuthResponsePrefix.length));
        const expected = hostState.authChallenges.get(session);
        const local = dependencies.getLocalAuthState();
        const key = local.proofKey;
        if (!expected || !key || response.sessionId !== session
            || response.eventId !== expected.eventId
            || response.challenge !== expected.challenge
            || !response.proof
            || local.eventId !== expected.eventId
            || !local.proofRequired) return true;
        const valid = await verifyLiveSyncProof(
            key,
            response.eventId,
            response.sessionId,
            response.challenge,
            response.proof,
        );
        if (!valid || hostState.channels.get(session) !== channel
            || hostState.authChallenges.get(session) !== expected) return true;
        hostState.authChallenges.delete(session);
        hostState.peerAuthenticatedEvents.set(session, response.eventId);
        const deviceId = hostState.peerDeviceIds.get(session);
        if (deviceId) {
            const peer = dependencies.rememberHostPeer(deviceId);
            if (peer.forcedPermissive) {
                peer.forcedPermissive = false;
                dependencies.persistedHostPeers.set(deviceId, peer);
                hostState.peerForcedPermissive.set(session, false);
                hostState.forcedPermissiveAcknowledged.delete(session);
                dependencies.persistSession();
            }
        }
        dependencies.renderHostPeers();
        await dependencies.syncHostPeer(session);
        return true;
    }

    async function handleClientAuthMessage(channel: RTCDataChannel, message: string): Promise<boolean> {
        if (message.startsWith(liveAuthChallengePrefix)) {
            const challenge = parseLiveAuthMessage(message.slice(liveAuthChallengePrefix.length));
            if (clientState.channel !== channel || !clientState.hostSyncState
                || challenge.eventId !== clientState.hostSyncState.eventId
                || challenge.sessionId !== clientState.hostSyncState.sessionId) return true;
            await answerChallenge(channel, challenge, () => clientState.channel === channel);
            await sendClientAuthChallenge();
            return true;
        }
        if (!message.startsWith(liveAuthResponsePrefix)) return false;
        const response = parseLiveAuthMessage(message.slice(liveAuthResponsePrefix.length));
        const expected = clientState.authChallenge;
        const local = dependencies.getLocalAuthState();
        const key = local.proofKey;
        if (!expected || !key || response.eventId !== expected.eventId
            || response.sessionId !== expected.sessionId
            || response.challenge !== expected.challenge
            || !response.proof
            || local.eventId !== expected.eventId
            || !local.proofRequired) return true;
        const valid = await verifyLiveSyncProof(
            key,
            response.eventId,
            response.sessionId,
            response.challenge,
            response.proof,
        );
        if (!valid || clientState.channel !== channel || clientState.authChallenge !== expected) return true;
        clientState.authChallenge = null;
        clientState.authenticatedEvent = response.eventId;
        await dependencies.syncClientPeer();
        return true;
    }

    return {
        createChallenge,
        peerRequiresProof,
        sendClientAuthChallenge,
        handleHostAuthMessage,
        handleClientAuthMessage,
    };
}
