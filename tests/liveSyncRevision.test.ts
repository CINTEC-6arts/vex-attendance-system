import { expect, test } from "bun:test";
import {
    compareLiveSyncRevisions,
    decodeLiveSyncRevisions,
    encodeLiveSyncRevisions,
    hasLiveSyncCausalPath,
    isLiveSyncChanges,
    isLiveSyncMetadata,
    type LiveSyncChange,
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

test("live sync metadata validates sequence, device references, and field bounds", () => {
    const metadata = {
        sequence: 1,
        revisions: {
            defaultDeviceId: "device-0",
            devices: ["device-1"],
            attendance: [[0, 2, 0]],
            inspection: [],
            removedStudents: [[0, 3, 0]],
        },
    };
    const lengths = { attendance: 1, inspection: 0, removedStudents: 1 };

    expect(isLiveSyncMetadata(metadata, lengths)).toBe(true);
    expect(isLiveSyncMetadata({ ...metadata, sequence: 0 }, lengths)).toBe(false);
    expect(isLiveSyncMetadata(metadata, { ...lengths, attendance: 0 })).toBe(false);
    expect(isLiveSyncMetadata({
        ...metadata,
        revisions: { ...metadata.revisions, devices: [] },
    }, lengths)).toBe(false);
    expect(isLiveSyncMetadata({
        ...metadata,
        revisions: { ...metadata.revisions, attendance: [[0, 1, 0], [0, 2, 0]] },
    }, lengths)).toBe(false);
});

test("change history validates fields and follows operation ancestry", () => {
    const root = { counter: 0, deviceId: "device-a" };
    const first: LiveSyncChange = {
        id: "device-a:1",
        field: "attendance",
        index: 0,
        base: root,
        revision: { counter: 1, deviceId: "device-a" },
        value: "present",
    };
    const next: LiveSyncChange = {
        id: "device-a:2",
        field: "attendance",
        index: 0,
        base: first.revision,
        revision: { counter: 2, deviceId: "device-a" },
        value: "absent",
    };
    const concurrent: LiveSyncChange = {
        id: "device-b:2",
        field: "attendance",
        index: 0,
        base: root,
        revision: { counter: 2, deviceId: "device-b" },
        value: "flagged",
    };
    const lengths = { attendance: 1, inspection: 0, removedStudents: 0 };

    expect(isLiveSyncChanges([first, next], lengths)).toBe(true);
    expect(isLiveSyncChanges([{ ...first, index: 1 }], lengths)).toBe(false);
    expect(isLiveSyncChanges([{ ...first, id: "mismatched-id" }], lengths)).toBe(false);
    expect(isLiveSyncChanges([{ ...first, value: "not-a-status" }], lengths)).toBe(false);
    expect(hasLiveSyncCausalPath([first, next], "attendance", 0, root, next.revision)).toBe(true);
    expect(hasLiveSyncCausalPath(
        [first, concurrent],
        "attendance",
        0,
        first.revision,
        concurrent.revision,
    )).toBe(false);
});
