import { expect, test } from "bun:test";
import { liveSnapshotPrefix } from "#lib/liveSyncMessage";
import { createSyncPayloadRouter } from "#src/sync/snapshot/payloadRouter";

test("sync payload router prioritises live signals and prefixed live snapshots", async () => {
    const calls: string[] = [];
    const route = createSyncPayloadRouter({
        handleLiveSignal: async (raw) => {
            calls.push(`signal:${raw}`);
            return raw === "signal";
        },
        requireConfidentialAccess: () => { calls.push("confidential"); },
        receiveLiveSnapshot: async (raw) => { calls.push(`live:${raw}`); },
        applySnapshotPayload: async (raw) => { calls.push(`snapshot:${raw}`); },
    });

    await route("signal");
    await route(`${liveSnapshotPrefix}live-body`);
    await route("ordinary-payload");

    expect(calls).toEqual([
        "signal:signal",
        "signal:" + liveSnapshotPrefix + "live-body",
        "confidential",
        "live:live-body",
        "signal:ordinary-payload",
        "snapshot:ordinary-payload",
    ]);
});

test("sync payload router forwards snapshot context and propagates access failures", async () => {
    const current = () => false;
    let snapshotContext: [boolean, boolean, boolean] | undefined;
    const route = createSyncPayloadRouter({
        handleLiveSignal: async () => false,
        requireConfidentialAccess: () => { throw new Error("confidential access required"); },
        receiveLiveSnapshot: async () => {},
        applySnapshotPayload: async (_raw, liveInitial, live, isCurrent) => {
            snapshotContext = [liveInitial, live, isCurrent === current];
        },
    });

    await route("payload", true, true, current);
    expect(snapshotContext).toEqual([true, true, true]);
    await expect(route(liveSnapshotPrefix + "body")).rejects.toThrow("confidential access required");
});
