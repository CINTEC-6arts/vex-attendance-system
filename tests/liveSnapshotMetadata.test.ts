import { expect, test } from "bun:test";
import type { LiveSyncChange, LiveSyncStatusRevisions } from "#lib/liveSyncRevision";
import { createSnapshotMetadataAppender } from "#src/sync/live/shared/snapshotMetadata";

test("snapshot metadata carries operations without exposing confidential fields to permissive peers", () => {
    const revisions: LiveSyncStatusRevisions = {
        attendance: [{ counter: 1, deviceId: "device-a" }],
        inspection: [{ counter: 2, deviceId: "device-a" }],
        removedStudents: [{ counter: 3, deviceId: "device-a" }],
    };
    const changes: LiveSyncChange[] = [
        {
            id: "device-a:1",
            field: "attendance",
            index: 0,
            base: { counter: 0, deviceId: "origin" },
            revision: revisions.attendance[0],
            value: "present",
        },
        {
            id: "device-a:2",
            field: "inspection",
            index: 0,
            base: { counter: 0, deviceId: "origin" },
            revision: revisions.inspection[0],
            value: "inspected",
        },
        {
            id: "device-a:3",
            field: "removedStudents",
            index: 0,
            base: { counter: 0, deviceId: "origin" },
            revision: revisions.removedStudents[0],
            value: true,
        },
    ];
    const appender = createSnapshotMetadataAppender({
        revisionStore: {
            synchronize: () => {},
            statusRevisions: revisions,
            getChanges: () => changes,
        },
        getDeviceId: () => "device-a",
    });

    const permissive = JSON.parse(appender.add(JSON.stringify({ m: "permissive" }), 1)) as {
        live: { sequence: number; changes: LiveSyncChange[]; revisions: { attendance: unknown[]; removedStudents: unknown[] } };
    };
    const confidential = JSON.parse(appender.add(JSON.stringify({ m: "confidential" }), 2)) as {
        live: { changes: LiveSyncChange[] };
    };

    expect(permissive.live.sequence).toBe(1);
    expect(permissive.live.changes.map((change) => change.field)).toEqual(["inspection"]);
    expect(permissive.live.revisions.attendance).toEqual([]);
    expect(permissive.live.revisions.removedStudents).toEqual([]);
    expect(confidential.live.changes).toEqual(changes);
});
