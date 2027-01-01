import { expect, test } from "bun:test";
import { liveDeferredStatusPrefix } from "#lib/liveSyncMessage";
import { ClientLiveSyncState } from "#src/sync/live/client/state";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createDeferredStatus } from "#src/sync/live/shared/deferredStatus";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

function createChannel(readyState: RTCDataChannelState, onSend: (message: string) => void): RTCDataChannel {
    return {
        readyState,
        send: onSend,
    } as unknown as RTCDataChannel;
}

test("deferred status reflects host inbox and client outbox or host-held counts", async () => {
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState(null);
    const statuses: string[] = [];
    let role: LiveSyncRole | null = LiveSyncRole.HOST;
    let inboxCount = 2;
    let outboxCount = 0;
    const status = createDeferredStatus({
        hostState,
        clientState,
        getRole: () => role,
        getEventId: () => "event",
        countSnapshots: async (direction) => direction === "inbox" ? inboxCount : outboxCount,
        setStatus: (message) => { statuses.push(message); },
    });

    await status.refresh();
    expect(statuses.at(-1)).toBe("2 encrypted confidential updates waiting to be reconciled.");

    role = LiveSyncRole.CLIENT;
    clientState.deferredHostCounts.set("event", 3);
    outboxCount = 1;
    await status.refresh();
    expect(statuses.at(-1)).toBe("1 encrypted confidential update waiting to reach the host.");

    outboxCount = 0;
    await status.refresh();
    expect(statuses.at(-1)).toBe("The host is holding 3 encrypted confidential updates for reconciliation.");
});

test("deferred queue status broadcasts only to open peers synced to that event", () => {
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState(null);
    const sent: string[] = [];
    hostState.channels.set("current", createChannel("open", (message) => sent.push(message)));
    hostState.channels.set("other-event", createChannel("open", (message) => sent.push(message)));
    hostState.channels.set("closed", createChannel("closed", (message) => sent.push(message)));
    hostState.peerSyncStates.set("current", {
        v: 1,
        deviceId: "device-a",
        eventId: "event-a",
        accessLevel: "confidential",
        proofRequired: true,
        datasetHash: "hash",
        inspectionHash: "inspection",
    });
    hostState.peerSyncStates.set("other-event", {
        v: 1,
        deviceId: "device-b",
        eventId: "event-b",
        accessLevel: "confidential",
        proofRequired: true,
        datasetHash: "hash",
        inspectionHash: "inspection",
    });
    let role: LiveSyncRole | null = LiveSyncRole.HOST;
    const status = createDeferredStatus({
        hostState,
        clientState,
        getRole: () => role,
        getEventId: () => "event-a",
        countSnapshots: async () => 0,
        setStatus: () => {},
    });

    status.broadcast("event-a", 4);

    expect(sent).toEqual([liveDeferredStatusPrefix + JSON.stringify({
        eventId: "event-a",
        pendingCount: 4,
    })]);

    role = LiveSyncRole.CLIENT;
    status.broadcast("event-a", 5);
    expect(sent).toHaveLength(1);
});
