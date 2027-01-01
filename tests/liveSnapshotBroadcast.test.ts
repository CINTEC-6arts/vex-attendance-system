import { expect, test } from "bun:test";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createLiveSnapshotBroadcaster } from "#src/sync/live/shared/snapshotBroadcast";
import { LiveSyncRole, type LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";

test("snapshot broadcasts are suppressed while applying and dispatched by role", async () => {
    const hostState = new HostLiveSyncState();
    hostState.channels.set("first", {} as RTCDataChannel);
    hostState.channels.set("second", {} as RTCDataChannel);
    let role: LiveSyncRoleType | null = null;
    let applyingSnapshot = false;
    const calls: string[] = [];
    const broadcaster = createLiveSnapshotBroadcaster({
        hostState,
        getRole: () => role,
        isApplyingSnapshot: () => applyingSnapshot,
        syncHostPeer: async (session) => { calls.push(`host:${session}`); },
        syncClientPeer: async () => { calls.push("client"); },
    });

    await broadcaster.broadcast();
    role = LiveSyncRole.HOST;
    applyingSnapshot = true;
    await broadcaster.broadcast();
    expect(calls).toEqual([]);

    applyingSnapshot = false;
    await broadcaster.broadcast();
    role = LiveSyncRole.CLIENT;
    await broadcaster.broadcast();
    expect(calls).toEqual(["host:first", "host:second", "client"]);
});
