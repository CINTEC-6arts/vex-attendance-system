import { expect, test } from "bun:test";
import { liveDeviceNamePrefix } from "#lib/liveSyncMessage";
import { ClientLiveSyncState } from "#src/sync/live/client/state";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createLiveDeviceIdentity } from "#src/sync/live/shared/deviceIdentity";
import {
    LiveSyncRole,
    type LiveSyncRole as LiveSyncRoleType,
    type PersistedHostPeer,
} from "#src/sync/live/shared/sessionStore";

function createChannel(send: (message: string) => void): RTCDataChannel {
    return {
        readyState: "open",
        send,
    } as unknown as RTCDataChannel;
}

test("client device name is sent only to its current channel unless explicitly refreshed", () => {
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState(null);
    const messages: string[] = [];
    const currentChannel = createChannel((message) => messages.push(message));
    clientState.channel = currentChannel;
    const identity = createLiveDeviceIdentity({
        hostState,
        clientState,
        sessionStore: { persist: () => {}, rememberPeer: () => ({ deviceId: "peer", forcedPermissive: false }) },
        getRole: () => LiveSyncRole.CLIENT,
        getDeviceName: () => "Tablet",
        showError: () => {},
    });

    identity.sendClientDeviceName(currentChannel);
    identity.sendClientDeviceName(currentChannel);
    identity.sendClientDeviceName(createChannel((message) => messages.push(message)));
    identity.sendClientDeviceName(currentChannel, true);

    expect(messages).toEqual([
        liveDeviceNamePrefix + "Tablet",
        liveDeviceNamePrefix + "Tablet",
    ]);
});

test("host identity persists remembered peers and sends names only on their active channel", () => {
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState("host-device");
    const messages: string[] = [];
    const activeChannel = createChannel((message) => messages.push(message));
    hostState.channels.set("session", activeChannel);
    const persisted: Array<[LiveSyncRoleType | null, string | null]> = [];
    const peers = new Map<string, PersistedHostPeer>();
    const identity = createLiveDeviceIdentity({
        hostState,
        clientState,
        sessionStore: {
            persist: (role, hostDeviceId) => {
                persisted.push([role, hostDeviceId]);
            },
            rememberPeer: (deviceId, deviceName) => {
                const peer = peers.get(deviceId) || { deviceId, forcedPermissive: false };
                if (deviceName !== undefined) peer.deviceName = deviceName;
                peers.set(deviceId, peer);
                return peer;
            },
        },
        getRole: () => LiveSyncRole.HOST,
        getDeviceName: () => "Host",
        showError: () => {},
    });

    identity.sendHostDeviceName("session", activeChannel);
    identity.sendHostDeviceName("session", createChannel((message) => messages.push(message)));
    const remembered = identity.rememberHostPeer("peer", "Guest");

    expect(messages).toEqual([liveDeviceNamePrefix + "Host"]);
    expect(remembered).toEqual({ deviceId: "peer", deviceName: "Guest", forcedPermissive: false });
    expect(persisted).toEqual([[LiveSyncRole.HOST, "host-device"]]);
});
