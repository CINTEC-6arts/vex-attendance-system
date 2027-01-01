import { expect, test } from "bun:test";
import {
    createLiveSyncProof,
    deriveLiveSyncProofKey,
    type LiveAuthMessage,
} from "#lib/liveSyncAuth";
import { liveAuthResponsePrefix } from "#lib/liveSyncMessage";
import { ClientLiveSyncState } from "#src/sync/clientLiveSyncState";
import { HostLiveSyncState } from "#src/sync/hostLiveSyncState";
import { createLiveSyncAuthentication } from "#src/sync/liveSyncAuthentication";

function createChannel(): RTCDataChannel {
    return {
        readyState: "open",
        send: () => {},
    } as unknown as RTCDataChannel;
}

test("host authenticates a peer on the channel that received its challenge", async () => {
    const eventId = "event-a";
    const sessionId = "session-a";
    const deviceId = "device-a";
    const challenge: LiveAuthMessage = {
        eventId,
        sessionId,
        challenge: "c".repeat(32),
    };
    const key = await deriveLiveSyncProofKey(new Uint8Array(32).fill(42), eventId);
    const proof = await createLiveSyncProof(key, eventId, sessionId, challenge.challenge);
    const peer = { deviceId, forcedPermissive: true };
    const peers = new Map([[deviceId, peer]]);
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState(null);
    const activeChannel = createChannel();
    hostState.channels.set(sessionId, activeChannel);
    hostState.authChallenges.set(sessionId, challenge);
    hostState.peerDeviceIds.set(sessionId, deviceId);
    hostState.forcedPermissiveAcknowledged.add(sessionId);
    let persisted = 0;
    let rendered = 0;
    let synchronised = 0;
    const authentication = createLiveSyncAuthentication({
        hostState,
        clientState,
        persistedHostPeers: peers,
        getLocalAuthState: () => ({
            eventId,
            accessLevel: "confidential",
            proofKey: key,
            proofRequired: true,
        }),
        rememberHostPeer: (id) => peers.get(id)!,
        persistSession: () => { persisted += 1; },
        renderHostPeers: () => { rendered += 1; },
        syncHostPeer: async () => { synchronised += 1; },
        syncClientPeer: async () => {},
    });

    const handled = await authentication.handleHostAuthMessage(
        sessionId,
        activeChannel,
        liveAuthResponsePrefix + JSON.stringify({ ...challenge, proof }),
    );

    expect(handled).toBe(true);
    expect(hostState.peerAuthenticatedEvents.get(sessionId)).toBe(eventId);
    expect(hostState.authChallenges.has(sessionId)).toBe(false);
    expect(hostState.peerForcedPermissive.get(sessionId)).toBe(false);
    expect(hostState.forcedPermissiveAcknowledged.has(sessionId)).toBe(false);
    expect(peer.forcedPermissive).toBe(false);
    expect(persisted).toBe(1);
    expect(rendered).toBe(1);
    expect(synchronised).toBe(1);
});

test("host ignores a valid proof delivered on a stale channel", async () => {
    const eventId = "event-a";
    const sessionId = "session-a";
    const challenge: LiveAuthMessage = {
        eventId,
        sessionId,
        challenge: "c".repeat(32),
    };
    const key = await deriveLiveSyncProofKey(new Uint8Array(32).fill(42), eventId);
    const proof = await createLiveSyncProof(key, eventId, sessionId, challenge.challenge);
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState(null);
    hostState.channels.set(sessionId, createChannel());
    hostState.authChallenges.set(sessionId, challenge);
    let synchronised = false;
    const authentication = createLiveSyncAuthentication({
        hostState,
        clientState,
        persistedHostPeers: new Map(),
        getLocalAuthState: () => ({
            eventId,
            accessLevel: "confidential",
            proofKey: key,
            proofRequired: true,
        }),
        rememberHostPeer: () => { throw new Error("No peer should be remembered."); },
        persistSession: () => {},
        renderHostPeers: () => {},
        syncHostPeer: async () => { synchronised = true; },
        syncClientPeer: async () => {},
    });

    const handled = await authentication.handleHostAuthMessage(
        sessionId,
        createChannel(),
        liveAuthResponsePrefix + JSON.stringify({ ...challenge, proof }),
    );

    expect(handled).toBe(true);
    expect(hostState.peerAuthenticatedEvents.has(sessionId)).toBe(false);
    expect(hostState.authChallenges.get(sessionId)).toEqual(challenge);
    expect(synchronised).toBe(false);
});
