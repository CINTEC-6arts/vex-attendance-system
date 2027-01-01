import { expect, test } from "bun:test";
import { ClientLiveSyncState } from "#src/sync/live/client/state";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createLiveSessionLifecycle } from "#src/sync/live/sessionLifecycle";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

function createPeer(close: () => void): RTCPeerConnection {
    return { close } as unknown as RTCPeerConnection;
}

function createChannel(close: () => void): RTCDataChannel {
    return {
        readyState: "open",
        close,
    } as unknown as RTCDataChannel;
}

test("failed client joins clear client state but leave other roles untouched", () => {
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState("host-device");
    const persistedPeers = new Map();
    let role: LiveSyncRole | null = LiveSyncRole.HOST;
    let persisted = 0;
    let deferredStatus = "queued";
    let uiResets = 0;
    const lifecycle = createLiveSessionLifecycle({
        hostState,
        clientState,
        persistedHostPeers: persistedPeers,
        getRole: () => role,
        setRole: (value) => { role = value; },
        stopCamera: () => {},
        stopKeepAlive: () => {},
        closeChannel: () => {},
        persistSession: () => { persisted += 1; },
        clearSession: () => {},
        setDeferredStatus: (message) => { deferredStatus = message; },
        resetFailedJoinUi: () => { uiResets += 1; },
        resetDisconnectedUi: () => {},
    });

    lifecycle.resetFailedJoin();

    expect(role).toBe(LiveSyncRole.HOST);
    expect(persisted).toBe(0);
    expect(deferredStatus).toBe("queued");
    expect(uiResets).toBe(0);

    role = LiveSyncRole.CLIENT;
    clientState.hostDeviceName = "Host";
    clientState.deviceNameSent = true;
    clientState.authenticatedEvent = "event";
    clientState.initialSnapshotPending = true;

    lifecycle.resetFailedJoin();

    expect(role).toBeNull();
    expect(clientState.hostDeviceId).toBeNull();
    expect(clientState.hostDeviceName).toBeNull();
    expect(clientState.deviceNameSent).toBe(false);
    expect(clientState.authenticatedEvent).toBeNull();
    expect(clientState.initialSnapshotPending).toBe(false);
    expect(persisted).toBe(1);
    expect(deferredStatus).toBe("");
    expect(uiResets).toBe(1);
});

test("disconnect closes peers and clears host/client session state", () => {
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState("host-device");
    const persistedPeers = new Map([["peer", { deviceId: "peer", forcedPermissive: false }]]);
    const closedChannels: RTCDataChannel[] = [];
    let closedPeers = 0;
    let cameraStopped = 0;
    let keepAliveStopped = 0;
    let sessionCleared = 0;
    let uiReset = 0;
    let role: LiveSyncRole | null = LiveSyncRole.HOST;
    const channel = createChannel(() => {});
    const clientChannel = createChannel(() => {});
    hostState.channels.set("session", channel);
    hostState.peers.set("session", createPeer(() => { closedPeers += 1; }));
    hostState.peerDeviceIds.set("session", "peer");
    hostState.pendingOfferSession = "session";
    clientState.channel = clientChannel;
    clientState.peer = createPeer(() => { closedPeers += 1; });
    clientState.hostDeviceName = "Host";
    clientState.authenticatedEvent = "event";
    clientState.awaitingConflictResolution = true;

    const lifecycle = createLiveSessionLifecycle({
        hostState,
        clientState,
        persistedHostPeers: persistedPeers,
        getRole: () => role,
        setRole: (value) => { role = value; },
        stopCamera: () => { cameraStopped += 1; },
        stopKeepAlive: () => { keepAliveStopped += 1; },
        closeChannel: (value) => { closedChannels.push(value); },
        persistSession: () => {},
        clearSession: () => { sessionCleared += 1; },
        setDeferredStatus: () => {},
        resetFailedJoinUi: () => {},
        resetDisconnectedUi: () => { uiReset += 1; },
    });

    lifecycle.disconnect();

    expect(cameraStopped).toBe(1);
    expect(keepAliveStopped).toBe(1);
    expect(closedChannels).toEqual([clientChannel, channel]);
    expect(closedPeers).toBe(2);
    expect(role).toBeNull();
    expect(hostState.channels.size).toBe(0);
    expect(hostState.peers.size).toBe(0);
    expect(hostState.peerDeviceIds.size).toBe(0);
    expect(hostState.pendingOfferSession).toBeNull();
    expect(clientState.channel).toBeNull();
    expect(clientState.peer).toBeNull();
    expect(clientState.hostDeviceName).toBeNull();
    expect(clientState.authenticatedEvent).toBeNull();
    expect(clientState.awaitingConflictResolution).toBe(false);
    expect(persistedPeers.size).toBe(0);
    expect(sessionCleared).toBe(1);
    expect(uiReset).toBe(1);
});
