import { expect, test } from "bun:test";
import { isPersistedLiveSession, LiveSyncRole } from "#src/sync/live/shared/sessionStore";

test("persisted live sessions accept supported roles and valid peer records", () => {
    expect(isPersistedLiveSession({
        v: 1,
        role: LiveSyncRole.HOST,
        hostDeviceId: "host-1",
        peers: [{
            deviceId: "client-1",
            deviceName: "Guest",
            forcedPermissive: false,
        }],
    })).toBe(true);
    expect(isPersistedLiveSession({
        v: 1,
        role: null,
        hostDeviceId: null,
        peers: [],
    })).toBe(true);
});

test("persisted live sessions reject malformed roles and peer metadata", () => {
    const valid = {
        v: 1,
        role: LiveSyncRole.CLIENT,
        hostDeviceId: "host-1",
        peers: [{ deviceId: "client-1", forcedPermissive: false }],
    };

    expect(isPersistedLiveSession({ ...valid, role: "server" })).toBe(false);
    expect(isPersistedLiveSession({
        ...valid,
        peers: [{ deviceId: "d".repeat(129), forcedPermissive: false }],
    })).toBe(false);
    expect(isPersistedLiveSession({
        ...valid,
        peers: [{ deviceId: "client-1", forcedPermissive: "false" }],
    })).toBe(false);
    expect(isPersistedLiveSession(null)).toBe(false);
});
