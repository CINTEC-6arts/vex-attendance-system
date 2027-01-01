import { expect, test } from "bun:test";
import { createLivePeerConnectionHandler } from "#src/sync/live/shared/peerConnection";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

function createPeer(connectionState: RTCPeerConnectionState): RTCPeerConnection {
    return { connectionState } as unknown as RTCPeerConnection;
}

function createChannel(onClose: () => void): RTCDataChannel {
    return {
        readyState: "open",
        close: onClose,
    } as unknown as RTCDataChannel;
}

test("connected host peers announce presence and start keep-alive", () => {
    const actions: string[] = [];
    const handler = createLivePeerConnectionHandler({
        getRole: () => LiveSyncRole.HOST,
        getClientDeviceCount: () => 0,
        getCurrentClientChannel: () => null,
        isIntentionallyClosed: () => false,
        getOpenHostChannelCount: () => 1,
        broadcastDeviceCount: (force) => { actions.push(`broadcast:${force}`); },
        setStatus: (message) => { actions.push(`status:${message}`); },
        setIndicator: () => {},
        showNotice: (message) => { actions.push(`notice:${message}`); },
        startKeepAlive: () => { actions.push("keep-alive-started"); },
        stopKeepAlive: () => { actions.push("keep-alive-stopped"); },
    });

    handler.handle(createPeer("connected"));

    expect(actions).toEqual([
        "status:Live host connected",
        "broadcast:true",
        "notice:Live host connected",
        "keep-alive-started",
    ]);
});

test("failed client peers close only channels that were not intentionally closed", () => {
    let closed = 0;
    let intentionallyClosed = false;
    const channel = createChannel(() => { closed += 1; });
    const handler = createLivePeerConnectionHandler({
        getRole: () => LiveSyncRole.CLIENT,
        getClientDeviceCount: () => 1,
        getCurrentClientChannel: () => channel,
        isIntentionallyClosed: () => intentionallyClosed,
        getOpenHostChannelCount: () => 0,
        broadcastDeviceCount: () => {},
        setStatus: () => {},
        setIndicator: () => {},
        showNotice: () => {},
        startKeepAlive: () => {},
        stopKeepAlive: () => {},
    });

    handler.handle(createPeer("failed"));
    intentionallyClosed = true;
    handler.handle(createPeer("closed"));

    expect(closed).toBe(1);
});
