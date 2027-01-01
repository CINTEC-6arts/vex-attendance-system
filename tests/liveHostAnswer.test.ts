import { expect, test } from "bun:test";
import type { LiveSignalDescription } from "#lib/liveSignal";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createHostLiveSyncAnswerHandler } from "#src/sync/live/host/orchestration";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

const answer: LiveSignalDescription = { type: "answer", sdp: "remote-answer" };

function createPeer(setRemoteDescription: (description: RTCSessionDescriptionInit) => Promise<void>): RTCPeerConnection {
    return { setRemoteDescription } as unknown as RTCPeerConnection;
}

test("host answer handler applies the active answer and updates status", async () => {
    const state = new HostLiveSyncState();
    state.pendingOfferSession = "session";
    let appliedDescription: RTCSessionDescriptionInit | undefined;
    state.peers.set("session", createPeer(async (description) => {
        appliedDescription = description;
    }));
    const messages: string[] = [];
    const acceptAnswer = createHostLiveSyncAnswerHandler({
        state,
        getRole: () => LiveSyncRole.HOST,
        setMessage: (message) => { messages.push(message); },
        showNotice: (message) => { messages.push(message); },
    });

    await acceptAnswer(answer);

    expect(appliedDescription).toEqual({ type: "answer", sdp: "remote-answer" });
    expect(state.pendingOfferSession).toBeNull();
    expect(messages).toEqual([
        "Connecting live-sync device...",
        "Answer received. Connecting to the live device...",
    ]);
});

test("host answer handler rejects invalid roles and stale offers", async () => {
    const state = new HostLiveSyncState();
    const acceptAnswer = createHostLiveSyncAnswerHandler({
        state,
        getRole: () => LiveSyncRole.CLIENT,
        setMessage: () => {},
        showNotice: () => {},
    });

    await expect(acceptAnswer(answer)).rejects.toThrow("This device is not hosting live sync.");

    const hostingAnswer = createHostLiveSyncAnswerHandler({
        state,
        getRole: () => LiveSyncRole.HOST,
        setMessage: () => {},
        showNotice: () => {},
    });
    await expect(hostingAnswer(answer)).rejects.toThrow("Create an offer before applying its answer.");
    state.pendingOfferSession = "session";
    await expect(hostingAnswer(answer)).rejects.toThrow(
        "The current WebRTC offer is no longer active. Generate a new offer.",
    );
});
