import { expect, test } from "bun:test";
import {
    getLiveSyncDataTier,
    isLivePeerSyncState,
    parseLivePeerSyncState,
    type LivePeerSyncState,
} from "#lib/liveSyncState";

function state(
    accessLevel: LivePeerSyncState["accessLevel"],
    datasetHash: string | null = null,
    inspectionHash: string | null = null,
    eventId: string | null = "event-1",
): LivePeerSyncState {
    return {
        v: 1,
        deviceId: "device",
        eventId,
        accessLevel,
        proofRequired: false,
        datasetHash,
        inspectionHash,
    };
}

test("live connection needs a selected event and access state before syncing", () => {
    expect(getLiveSyncDataTier(state(null), state("confidential", "full", "inspection"))).toBeNull();
    expect(getLiveSyncDataTier(
        state("confidential", "full", "inspection", null),
        state("confidential", "full", "inspection"),
    )).toBeNull();
});

test("confidential snapshots require matching event and full-data fingerprints", () => {
    expect(getLiveSyncDataTier(
        state("confidential", "full-a", "inspection"),
        state("confidential", "full-a", "inspection"),
    )).toBe("confidential");
    expect(getLiveSyncDataTier(
        state("confidential", "full-a", "inspection"),
        state("confidential", "full-b", "inspection"),
    )).toBe("permissive");
    expect(getLiveSyncDataTier(
        state("confidential", "full-a", "inspection-a"),
        state("confidential", "full-b", "inspection-b"),
    )).toBeNull();
    expect(getLiveSyncDataTier(
        state("confidential", "full-a", "inspection", "event-1"),
        state("confidential", "full-a", "inspection", "event-2"),
    )).toBeNull();
});

test("mixed access syncs only matching inspection data", () => {
    expect(getLiveSyncDataTier(
        state("confidential", "full-a", "inspection"),
        state("permissive", null, "inspection"),
    )).toBe("permissive");
    expect(getLiveSyncDataTier(
        state("confidential", "full-a", "inspection-a"),
        state("permissive", null, "inspection-b"),
    )).toBeNull();
});

test("live data sync resumes across a client access downgrade and upgrade", () => {
    const confidential = state("confidential", "full", "inspection");
    const permissive = state("permissive", null, "inspection");

    expect(getLiveSyncDataTier(confidential, permissive)).toBe("permissive");
    expect(getLiveSyncDataTier(permissive, confidential)).toBe("permissive");
    expect(getLiveSyncDataTier(confidential, confidential)).toBe("confidential");
});

test("live peer sync state validation enforces bounded identity and fingerprint fields", () => {
    const valid = state("confidential", "full", "inspection");
    expect(isLivePeerSyncState(valid)).toBe(true);
    expect(isLivePeerSyncState({ ...valid, deviceId: "d".repeat(129) })).toBe(false);
    expect(isLivePeerSyncState({ ...valid, datasetHash: "h".repeat(257) })).toBe(false);
    expect(isLivePeerSyncState({ ...valid, sessionId: 3 })).toBe(false);
});

test("live peer sync state parser rejects malformed and invalid messages", () => {
    const valid = state("permissive", null, "inspection");
    expect(parseLivePeerSyncState(JSON.stringify(valid))).toEqual(valid);
    expect(() => parseLivePeerSyncState("{")).toThrow("The connected device sent invalid sync information.");
    expect(() => parseLivePeerSyncState(JSON.stringify({ ...valid, proofRequired: "no" })))
        .toThrow("The connected device sent invalid sync information.");
});
