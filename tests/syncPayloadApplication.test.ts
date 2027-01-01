import { expect, test } from "bun:test";
import type * as core from "#src/core";
import type { LiveSyncChange } from "#lib/liveSyncRevision";
import { createSyncPayloadApplier } from "#src/sync/snapshot/payloadApplication";

test("permissive QR payload application updates inspection, notes, and the refreshed QR", async () => {
    const events: string[] = [];
    const applier = createSyncPayloadApplier({
        revisionStore: {
            synchronize: () => events.push("synchronize"),
            getRevision: () => ({ counter: 0, deviceId: "local" }),
            getChanges: () => [],
            mergeIncomingChanges: () => events.push("merge-changes"),
            acceptIncomingRevision: () => {},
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
        getSnapshotChanges: () => [],
        applyLiveInspectionStatuses: () => events.push("apply-live-inspection"),
        applyLiveRemovedStudents: () => events.push("apply-live-removed-students"),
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

test("live initial payloads expose concurrent changes to conflict review", async () => {
    const record = {} as core.RecordEntry;
    const baseline = { counter: 0, deviceId: "origin" };
    const localRevision = { counter: 1, deviceId: "host" };
    const incomingRevision = { counter: 2, deviceId: "guest" };
    const localChange = {
        id: "host:1",
        field: "attendance" as const,
        index: 0,
        base: baseline,
        revision: localRevision,
        value: "present",
    };
    const incomingChange = {
        id: "guest:2",
        field: "attendance" as const,
        index: 0,
        base: baseline,
        revision: incomingRevision,
        value: "absent",
    };
    const changes: LiveSyncChange[] = [localChange];
    let status = "present" as core.AttendanceStatus;
    let conflictCount = 0;
    let reviewedInitialSnapshot = false;
    const applier = createSyncPayloadApplier({
        revisionStore: {
            synchronize: () => {},
            getRevision: () => localRevision,
            getChanges: () => changes,
            mergeIncomingChanges: (incoming) => changes.push(...incoming),
            acceptIncomingRevision: () => {},
            markObserved: () => {},
            persist: () => {},
        },
        conflictReview: {
            clear: () => { conflictCount = 0; },
            add: () => { conflictCount += 1; },
            hasConflicts: () => conflictCount > 0,
            render: (_counts, _imported, initial) => { reviewedInitialSnapshot = initial; },
            applySelected: () => 0,
        },
        getEventId: () => "event-1",
        getAccessLevel: () => "confidential",
        getRecords: () => [record],
        getDatasetHash: async () => "dataset-hash",
        getInspectionDatasetHash: async () => "inspection-hash",
        requireConfidentialAccess: () => {},
        getSnapshotRevisions: () => ({
            attendance: [incomingRevision],
            inspection: [],
            removedStudents: [baseline],
        }),
        getSnapshotChanges: () => [incomingChange],
        applyLiveInspectionStatuses: () => {},
        applyLiveRemovedStudents: () => {},
        applyInspectionStatuses: () => {},
        mergeEventNotes: () => {},
        mergeRemovedStudentIndices: () => {},
        decodePackedStatuses: () => [[0, "absent" as core.AttendanceStatus]],
        isAttendanceStatus: (value): value is core.AttendanceStatus =>
            value === "unprocessed" || value === "present" || value === "absent" || value === "flagged",
        getUnprocessedStatus: () => "unprocessed" as core.AttendanceStatus,
        attendanceStatuses: ["unprocessed", "present", "absent", "flagged"] as core.AttendanceStatus[],
        getAttendanceStatus: () => status,
        setAttendanceStatus: (_record, incoming) => { status = incoming; },
        saveAttendance: () => {},
        renderPreservingScroll: () => {},
        refreshSyncQr: async () => {},
        setSyncMessage: () => {},
    });
    const payload: core.ParsedSyncPayload = {
        v: 6,
        m: "confidential",
        e: "event-1",
        h: "dataset-hash",
        s: "packed",
        r: [],
        d: { id: "guest", role: "device" },
        n: { teams: [], students: [] },
    };

    await applier.apply(JSON.stringify(payload), true, true);

    expect(conflictCount).toBe(1);
    expect(String(status)).toBe("present");
    expect(reviewedInitialSnapshot).toBe(true);
});
