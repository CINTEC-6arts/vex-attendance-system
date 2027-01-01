import type * as core from "#src/core";
import { unpackInspectionStatuses } from "#lib/inspectionSync";
import {
    compareLiveSyncRevisions,
    decodeLiveSyncRevisions,
    isLiveSyncMetadata,
    type LiveSyncChange,
    type LiveSyncRevision,
    type LiveSyncStatusRevisions,
} from "#lib/liveSyncRevision";
import type { BrowserLiveRevisionStore } from "#src/sync/live/shared/revisionStore";

type RevisionStore = Pick<
    BrowserLiveRevisionStore,
    "synchronize" | "getRevision" | "acceptIncomingRevision"
>;
type InspectionTeam = ReturnType<typeof core.getEventInspectionTeams>[number];

export type LiveRevisionReconciliationDependencies = {
    revisionStore: RevisionStore;
    getRecordCount(): number;
    getInspectionTeamCount(): number;
    getInspectionTeams(): InspectionTeam[];
    getRemovedStudentIndices(): number[];
    getTeamInspectionStatus(teamCode: string, division: InspectionTeam["division"]): core.InspectionStatus;
    setInspectionStatus(
        teamCode: string,
        division: InspectionTeam["division"],
        status: core.InspectionStatus,
        sourceDevice: core.SyncDevice,
    ): void;
    saveInspection(): void;
    mergeRemovedStudentIndices(indices: number[], sourceDevice: core.SyncDevice): void;
    unpackInspectionStatuses(value: string, count: number): number[];
    inspectionStatusCodes: core.InspectionStatus[];
    notInspectedStatus: string;
};

export function createLiveRevisionReconciliation(
    dependencies: LiveRevisionReconciliationDependencies,
) {
    function getLiveRevisionLengths(accessLevel: core.AccessLevel): {
        attendance: number;
        inspection: number;
        removedStudents: number;
    } {
        const confidential = accessLevel === "confidential";
        return {
            attendance: confidential ? dependencies.getRecordCount() : 0,
            inspection: dependencies.getInspectionTeamCount(),
            removedStudents: confidential ? dependencies.getRecordCount() : 0,
        };
    }

    function getSnapshotRevisions(payload: core.ParsedSyncPayload): LiveSyncStatusRevisions {
        if ((payload.m !== "permissive" && payload.m !== "confidential")
            || !isLiveSyncMetadata(payload.live, getLiveRevisionLengths(payload.m))) {
            throw new Error("The live sync snapshot does not contain valid revisions.");
        }
        const recordCount = dependencies.getRecordCount();
        return decodeLiveSyncRevisions(payload.live.revisions, {
            attendance: payload.m === "confidential" ? recordCount : 0,
            inspection: dependencies.getInspectionTeamCount(),
            removedStudents: payload.m === "confidential" ? recordCount : 0,
        });
    }

    function getSnapshotChanges(payload: core.ParsedSyncPayload): LiveSyncChange[] {
        if ((payload.m !== "permissive" && payload.m !== "confidential")
            || !isLiveSyncMetadata(payload.live, getLiveRevisionLengths(payload.m))) {
            throw new Error("The live sync snapshot does not contain valid revisions.");
        }
        return payload.live.changes || [];
    }

    function applyInspectionStatuses(
        value: string | undefined,
        incomingRevisions: LiveSyncRevision[],
        preserveNotInspected: boolean,
        sourceDevice: core.SyncDevice,
    ): void {
        if (value === undefined) return;
        const { revisionStore } = dependencies;
        revisionStore.synchronize();
        const teams = dependencies.getInspectionTeams();
        const statusCodes = dependencies.unpackInspectionStatuses(value, teams.length);
        let changed = false;
        teams.forEach((team, index) => {
            const status = dependencies.inspectionStatusCodes[statusCodes[index]];
            const incomingRevision = incomingRevisions[index];
            if (!status || !incomingRevision) {
                throw new Error("This live sync contains invalid inspection revisions.");
            }
            if (compareLiveSyncRevisions(incomingRevision, revisionStore.getRevision("inspection", index)) <= 0) return;
            if (!(preserveNotInspected && status === dependencies.notInspectedStatus)
                && dependencies.getTeamInspectionStatus(team.teamCode, team.division) !== status) {
                dependencies.setInspectionStatus(team.teamCode, team.division, status, sourceDevice);
                changed = true;
            }
            revisionStore.acceptIncomingRevision("inspection", index, incomingRevision);
        });
        if (changed) dependencies.saveInspection();
    }

    function applyRemovedStudents(
        removedIndices: number[],
        incomingRevisions: LiveSyncRevision[],
        sourceDevice: core.SyncDevice,
    ): void {
        const { revisionStore } = dependencies;
        revisionStore.synchronize();
        const removed = new Set(dependencies.getRemovedStudentIndices());
        const incomingRemoved = new Set(removedIndices);
        const recordCount = dependencies.getRecordCount();
        for (let index = 0; index < recordCount; index += 1) {
            const incomingRevision = incomingRevisions[index];
            if (!incomingRevision) throw new Error("This live sync contains invalid student revisions.");
            if (compareLiveSyncRevisions(incomingRevision, revisionStore.getRevision("removedStudents", index)) <= 0) continue;
            if (incomingRemoved.has(index)) removed.add(index);
            else removed.delete(index);
            revisionStore.acceptIncomingRevision("removedStudents", index, incomingRevision);
        }
        dependencies.mergeRemovedStudentIndices([...removed], sourceDevice);
    }

    return {
        getLiveRevisionLengths,
        getSnapshotRevisions,
        getSnapshotChanges,
        applyInspectionStatuses,
        applyRemovedStudents,
    };
}
