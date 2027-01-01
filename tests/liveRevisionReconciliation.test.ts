import { expect, test } from "bun:test";
import { encodeLiveSyncRevisions, type LiveSyncStatusRevisions } from "#lib/liveSyncRevision";
import { createLiveRevisionReconciliation } from "#src/sync/live/shared/revisionReconciliation";
import type * as core from "#src/core";

function createReconciliation(recordCount: number, inspectionCount: number) {
    const revisions: LiveSyncStatusRevisions = {
        attendance: Array.from({ length: recordCount }, () => ({ counter: 0, deviceId: "device-1" })),
        inspection: Array.from({ length: inspectionCount }, () => ({ counter: 0, deviceId: "device-1" })),
        removedStudents: Array.from({ length: recordCount }, () => ({ counter: 0, deviceId: "device-1" })),
    };
    return createLiveRevisionReconciliation({
        revisionStore: {
            synchronize: () => {},
            getRevision: (field, index) => revisions[field][index],
            acceptIncomingRevision: (field, index, revision) => {
                revisions[field][index] = revision;
            },
        },
        getRecordCount: () => recordCount,
        getInspectionTeamCount: () => inspectionCount,
        getInspectionTeams: () => [],
        getRemovedStudentIndices: () => [],
        getTeamInspectionStatus: () => {
            throw new Error("Inspection status should not be read by these tests.");
        },
        setInspectionStatus: () => {},
        saveInspection: () => {},
        mergeRemovedStudentIndices: () => {},
        unpackInspectionStatuses: () => [],
        inspectionStatusCodes: [],
        notInspectedStatus: "not-inspected",
    });
}

test("snapshot revisions use access-specific record and inspection counts", () => {
    const reconciliation = createReconciliation(2, 3);

    expect(reconciliation.getLiveRevisionLengths("confidential")).toEqual({
        attendance: 2,
        inspection: 3,
        removedStudents: 2,
    });
    expect(reconciliation.getLiveRevisionLengths("permissive")).toEqual({
        attendance: 0,
        inspection: 3,
        removedStudents: 0,
    });
});

test("snapshot revision decoding validates and preserves the event dimensions", () => {
    const reconciliation = createReconciliation(2, 1);
    const revisions: LiveSyncStatusRevisions = {
        attendance: [
            { counter: 4, deviceId: "device-2" },
            { counter: 0, deviceId: "device-1" },
        ],
        inspection: [{ counter: 2, deviceId: "device-2" }],
        removedStudents: [
            { counter: 0, deviceId: "device-1" },
            { counter: 0, deviceId: "device-1" },
        ],
    };
    const metadata = {
        sequence: 1,
        revisions: encodeLiveSyncRevisions(revisions, "device-1"),
    };
    const payload: core.ParsedSyncPayload = { m: "confidential", live: metadata };

    expect(reconciliation.getSnapshotRevisions(payload)).toEqual(revisions);
    expect(() => reconciliation.getSnapshotRevisions({
        ...payload,
        live: {
            ...metadata,
            sequence: 0,
        },
    })).toThrow("does not contain valid revisions");
});
