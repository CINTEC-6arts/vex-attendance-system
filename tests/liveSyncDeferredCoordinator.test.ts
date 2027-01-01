import { expect, test } from "bun:test";
import { ClientLiveSyncState } from "#src/sync/live/client/state";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createDeferredSync } from "#src/sync/live/shared/deferredSync";

function createCoordinator() {
    const clientState = new ClientLiveSyncState(null);
    clientState.hostSyncState = {
        v: 1,
        deviceId: "host-1",
        eventId: "event-1",
        accessLevel: "confidential",
        proofRequired: false,
        datasetHash: null,
        inspectionHash: null,
    };
    const refreshedEvents: (string | undefined)[] = [];
    const coordinator = createDeferredSync({
        hostState: new HostLiveSyncState(),
        clientState,
        getLocalState: () => ({
            eventId: "event-1",
            accessLevel: "confidential",
            deviceId: "client-1",
            key: null,
        }),
        getEventIds: () => ["event-1"],
        getPayloadRole: () => "device",
        createPayload: async () => "",
        addSnapshotMetadata: (raw) => raw,
        refreshStatus: async (eventId) => {
            refreshedEvents.push(eventId);
        },
        broadcastQueueStatus: () => {},
        reconcile: async () => {},
        showError: () => {},
    });

    return { clientState, coordinator, refreshedEvents };
}

test("deferred queue status applies only to the current host event", async () => {
    const { clientState, coordinator, refreshedEvents } = createCoordinator();

    await coordinator.handleQueueStatus(JSON.stringify({
        eventId: "event-1",
        pendingCount: 3,
    }));
    await coordinator.handleQueueStatus(JSON.stringify({
        eventId: "event-2",
        pendingCount: 8,
    }));

    expect(clientState.deferredHostCounts.get("event-1")).toBe(3);
    expect(clientState.deferredHostCounts.has("event-2")).toBe(false);
    expect(refreshedEvents).toEqual(["event-1"]);
});

test("deferred queue messages reject malformed status and acknowledgements", async () => {
    const { coordinator } = createCoordinator();

    await expect(coordinator.handleQueueStatus(JSON.stringify({
        eventId: "event-1",
        pendingCount: 257,
    }))).rejects.toThrow("invalid deferred-update status");
    await expect(coordinator.handleAcknowledgement(JSON.stringify({
        id: "snapshot-1",
        eventId: "event-1",
        pendingCount: -1,
    }))).rejects.toThrow("invalid deferred-update acknowledgement");
});
