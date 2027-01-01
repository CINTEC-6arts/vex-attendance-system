import { expect, test } from "bun:test";
import type * as core from "#src/core";
import { createSyncPayloadApplier } from "#src/sync/snapshot/payloadApplication";

test("permissive QR payload application updates inspection, notes, and the refreshed QR", async () => {
    const events: string[] = [];
    const applier = createSyncPayloadApplier({
        revisionStore: {
            synchronize: () => events.push("synchronize"),
            markObserved: () => events.push("mark-observed"),
            persist: () => events.push("persist"),
        },
        conflictReview: {
            clear: () => {},
            add: () => {},
            hasConflicts: () => false,
            render: () => {},
            applySelected: () => 0,
        },
        getEventId: () => "event-1",
        getAccessLevel: () => "permissive",
        getRecords: () => [],
        getDatasetHash: async () => "confidential-hash",
        getInspectionDatasetHash: async () => "inspection-hash",
        requireConfidentialAccess: () => {},
        getSnapshotRevisions: () => ({
            attendance: [],
            inspection: [],
            removedStudents: [],
        }),
        applyLiveInspectionStatuses: () => events.push("apply-live-inspection"),
        applyInspectionStatuses: (value, source) =>
            events.push(`apply-inspection:${value}:${source}`),
        mergeEventNotes: (_notes, source) => events.push(`merge-notes:${source}`),
        mergeRemovedStudentIndices: () => events.push("merge-removed-students"),
        decodePackedStatuses: () => [],
        isAttendanceStatus: (value): value is core.AttendanceStatus => false,
        getUnprocessedStatus: () => {
            throw new Error("No attendance records should be processed.");
        },
        attendanceStatuses: [],
        getAttendanceStatus: () => {
            throw new Error("No attendance records should be processed.");
        },
        setAttendanceStatus: () => {},
        saveAttendance: () => events.push("save-attendance"),
        renderPreservingScroll: () => {
            events.push("render");
        },
        refreshSyncQr: async () => {
            events.push("refresh-qr");
        },
        setSyncMessage: (message) => events.push(`message:${message}`),
    });
    const payload: core.ParsedSyncPayload = {
        v: 6,
        m: "permissive",
        e: "event-1",
        h: "inspection-hash",
        s: "",
        i: "packed-inspection",
        r: [],
        d: { id: "guest-1", role: "device" },
        n: { teams: [], students: [] },
    };

    await applier.apply(JSON.stringify(payload));

    expect(events).toEqual([
        "apply-inspection:packed-inspection:qr-sync",
        "merge-notes:qr-sync",
        "render",
        "refresh-qr",
        "message:Inspection statuses and team notes synced. Share or scan the updated QR code.",
    ]);
});
