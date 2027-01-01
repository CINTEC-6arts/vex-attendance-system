import { expect, test } from "bun:test";
import {
    compareLiveSyncRevisions,
    decodeLiveSyncRevisions,
    encodeLiveSyncRevisions,
    type LiveSyncStatusRevisions,
} from "#lib/liveSyncRevision";

test("live revisions encode sparsely and round-trip all field groups", () => {
    const revisions: LiveSyncStatusRevisions = {
        attendance: [{ counter: 4, deviceId: "device-a" }, { counter: 0, deviceId: "device-b" }],
        inspection: [{ counter: 5, deviceId: "device-b" }],
        removedStudents: [{ counter: 6, deviceId: "device-a" }],
    };
    const encoded = encodeLiveSyncRevisions(revisions, "device-a");

    expect(encoded.defaultDeviceId).toBe("device-b");
    expect(encoded.devices).toEqual(["device-a", "device-b"]);
    expect(decodeLiveSyncRevisions(encoded, {
        attendance: 2,
        inspection: 1,
        removedStudents: 1,
    })).toEqual(revisions);
});

test("equal revision counters use a stable device ID tie-break", () => {
    expect(compareLiveSyncRevisions(
        { counter: 4, deviceId: "device-a" },
        { counter: 4, deviceId: "device-b" },
    )).toBeLessThan(0);
    expect(compareLiveSyncRevisions(
        { counter: 5, deviceId: "device-a" },
        { counter: 4, deviceId: "device-z" },
    )).toBeGreaterThan(0);
});
