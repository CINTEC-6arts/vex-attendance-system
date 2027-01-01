import { expect, test } from "bun:test";
import type * as core from "#src/core";
import { createLiveSnapshotApplier } from "#src/sync/live/shared/snapshotApplication";

function createApplier(events: string[]) {
    return createLiveSnapshotApplier({
        clientState: { awaitingConflictResolution: false },
        revisionStore: {
            synchronize: () => events.push("synchronize"),
            getRevision: () => ({ counter: 0, deviceId: "local" }),
            acceptIncomingRevision: () => {},
            markObserved: () => events.push("mark-observed"),
            persist: () => events.push("persist"),
        },
        getEventId: () => "event-1",
        getRecords: () => [],
        requireConfidentialAccess: () => events.push("require-access"),
        getDatasetHash: async () => {
            events.push("get-hash");
            return "dataset-hash";
        },
        mergeEventNotes: () => events.push("merge-notes"),
        getSnapshotRevisions: () => ({
            attendance: [],
            inspection: [],
            removedStudents: [],
        }),
        applyRemovedStudents: () => events.push("apply-removed"),
        applyInspectionStatuses: () => events.push("apply-inspection"),
        decodePackedStatuses: () => [],
        isAttendanceStatus: (value): value is core.AttendanceStatus => false,
        getUnprocessedStatus: () => {
            throw new Error("No attendance records should be processed.");
        },
        getAttendanceStatus: () => {
            throw new Error("No attendance records should be processed.");
        },
        setAttendanceStatus: () => {},
        saveAttendance: () => events.push("save-attendance"),
        renderPreservingScroll: () => events.push("render"),
        setPendingConflictMessage: () => {},
        isPendingConflictDialogOpen: () => false,
        showPendingConflictDialog: () => {},
        closePendingConflictDialog: () => {},
        showSyncToast: () => {},
    });
}

test("stale live snapshots do not mutate local state after checking the dataset hash", async () => {
    const events: string[] = [];
    const applier = createApplier(events);
    const payload: core.ParsedSyncPayload = {
        v: 6,
        m: "confidential",
        e: "event-1",
        h: "dataset-hash",
        s: "",
        r: [],
        d: { id: "guest-1", role: "device" },
        n: { teams: [], students: [] },
    };

    await applier.apply(JSON.stringify(payload), true, false, () => false);

    expect(events).toEqual(["require-access", "synchronize", "get-hash"]);
});
