import { expect, test } from "bun:test";
import { ClientLiveSyncState } from "#src/sync/live/client/state";
import { createLiveSnapshotReceiver } from "#src/sync/live/shared/snapshotReceiver";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

test("invalid live snapshot revisions always release the applying-snapshot guard", async () => {
    const applyingStates: boolean[] = [];
    const clientState = new ClientLiveSyncState(null);
    clientState.hostSyncState = {
        v: 1,
        deviceId: "host-1",
        eventId: "event-1",
        accessLevel: "permissive",
        proofRequired: false,
        datasetHash: null,
        inspectionHash: "inspection-hash",
    };
    const receiver = createLiveSnapshotReceiver({
        hostState: new HostLiveSyncState(),
        clientState,
        getRole: () => LiveSyncRole.CLIENT,
        getEventId: () => "event-1",
        getLocalSyncState: async () => {
            throw new Error("Invalid revisions must be rejected before reading local sync state.");
        },
        getRevisionLengths: () => ({
            attendance: 0,
            inspection: 0,
            removedStudents: 0,
        }),
        getDataTier: () => null,
        peerRequiresProof: () => false,
        setApplyingSnapshot: (applying) => applyingStates.push(applying),
        applySyncPayload: async () => {},
        applyConfidentialSnapshot: async () => {},
        syncHostPeers: async () => {},
    });

    await expect(receiver.receive(JSON.stringify({
        e: "event-1",
        m: "permissive",
        live: { sequence: 1 },
    }))).rejects.toThrow("invalid live-sync revisions");

    expect(applyingStates).toEqual([true, false]);
});
