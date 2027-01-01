import { expect, test } from "bun:test";
import type * as core from "#src/core";
import type { LiveSyncChange } from "#lib/liveSyncRevision";
import { createLiveSnapshotApplier } from "#src/sync/live/shared/snapshotApplication";

function createApplier(events: string[]) {
    return createLiveSnapshotApplier({
        clientState: { awaitingConflictResolution: false },
        revisionStore: {
            synchronize: () => events.push("synchronize"),
            getRevision: () => ({ counter: 0, deviceId: "local" }),
            getChanges: () => [],
            mergeIncomingChanges: () => {},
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
        getSnapshotChanges: () => [],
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

function createConflictApplier(
    localRevision: { counter: number; deviceId: string },
    incomingChange: {
        id: string;
        field: "attendance";
        index: number;
        base: { counter: number; deviceId: string };
        revision: { counter: number; deviceId: string };
        value: string;
    },
) {
    const record = {} as core.RecordEntry;
    const localChanges: LiveSyncChange[] = [{
        ...incomingChange,
        id: `${localRevision.deviceId}:${localRevision.counter}`,
        base: { counter: 0, deviceId: "origin" },
        revision: localRevision,
        value: "present",
    }];
    const knownChanges: LiveSyncChange[] = [...localChanges];
    const clientState = { awaitingConflictResolution: false };
    let status = "present" as core.AttendanceStatus;
    let pendingMessage = "";
    let pendingDialogShown = false;
    const applier = createLiveSnapshotApplier({
        clientState,
        revisionStore: {
            synchronize: () => {},
            getRevision: () => localRevision,
            getChanges: () => knownChanges,
            mergeIncomingChanges: (changes) => knownChanges.push(...changes),
            acceptIncomingRevision: () => {},
            markObserved: () => {},
            persist: () => {},
        },
        getEventId: () => "event-1",
        getRecords: () => [record],
        requireConfidentialAccess: () => {},
        getDatasetHash: async () => "dataset-hash",
        mergeEventNotes: () => {},
        getSnapshotRevisions: () => ({
            attendance: [incomingChange.revision],
            inspection: [],
            removedStudents: [],
        }),
        getSnapshotChanges: () => [incomingChange],
        applyRemovedStudents: () => {},
        applyInspectionStatuses: () => {},
        decodePackedStatuses: () => [[0, "absent" as core.AttendanceStatus]],
        isAttendanceStatus: (value): value is core.AttendanceStatus =>
            value === "unprocessed" || value === "present" || value === "absent" || value === "flagged",
        getUnprocessedStatus: () => "unprocessed" as core.AttendanceStatus,
        getAttendanceStatus: () => status,
        setAttendanceStatus: (_record, incoming) => { status = incoming; },
        saveAttendance: () => {},
        renderPreservingScroll: () => {},
        setPendingConflictMessage: (message) => { pendingMessage = message; },
        isPendingConflictDialogOpen: () => false,
        showPendingConflictDialog: () => { pendingDialogShown = true; },
        closePendingConflictDialog: () => {},
        showSyncToast: () => {},
    });
    return {
        applier,
        clientState,
        getStatus: () => status,
        getPendingMessage: () => pendingMessage,
        wasPendingDialogShown: () => pendingDialogShown,
    };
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

test("initial snapshots report concurrent operations but apply causally later operations", async () => {
    const origin = { counter: 0, deviceId: "origin" };
    const concurrent = createConflictApplier(
        { counter: 1, deviceId: "guest" },
        {
            id: "host:2",
            field: "attendance",
            index: 0,
            base: origin,
            revision: { counter: 2, deviceId: "host" },
            value: "absent",
        },
    );
    const payload: core.ParsedSyncPayload = {
        v: 6,
        m: "confidential",
        e: "event-1",
        h: "dataset-hash",
        s: "packed",
        r: [],
        d: { id: "host", role: "hub" },
        n: { teams: [], students: [] },
    };

    await concurrent.applier.apply(JSON.stringify(payload), true, true);

    expect(String(concurrent.getStatus())).toBe("present");
    expect(concurrent.clientState.awaitingConflictResolution).toBe(true);
    expect(concurrent.getPendingMessage()).toContain("1 conflicting status");
    expect(concurrent.wasPendingDialogShown()).toBe(true);

    const sequential = createConflictApplier(
        origin,
        {
            id: "host:1",
            field: "attendance",
            index: 0,
            base: origin,
            revision: { counter: 1, deviceId: "host" },
            value: "absent",
        },
    );
    await sequential.applier.apply(JSON.stringify(payload), true, true);

    expect(String(sequential.getStatus())).toBe("absent");
    expect(sequential.clientState.awaitingConflictResolution).toBe(false);
    expect(sequential.wasPendingDialogShown()).toBe(false);
});
