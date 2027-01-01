import type * as core from "#src/core";
import { encodeLiveSyncRevisions, type LiveSyncMetadata, type LiveSyncStatusRevisions } from "#lib/liveSyncRevision";
import type { BrowserLiveRevisionStore } from "#src/sync/live/shared/revisionStore";

type RevisionStore = Pick<BrowserLiveRevisionStore, "synchronize" | "statusRevisions" | "getChanges">;

export type SnapshotMetadataDependencies = {
    revisionStore: RevisionStore;
    getDeviceId(): string;
};

export function createSnapshotMetadataAppender(dependencies: SnapshotMetadataDependencies) {
    function add(raw: string, sequence: number): string {
        dependencies.revisionStore.synchronize();
        const snapshot = JSON.parse(raw) as core.SyncPayload;
        const revisions: LiveSyncStatusRevisions = snapshot.m === "permissive"
            ? {
                attendance: [],
                inspection: dependencies.revisionStore.statusRevisions.inspection,
                removedStudents: [],
            }
            : {
                attendance: dependencies.revisionStore.statusRevisions.attendance,
                inspection: dependencies.revisionStore.statusRevisions.inspection,
                removedStudents: dependencies.revisionStore.statusRevisions.removedStudents,
            };
        const live: LiveSyncMetadata = {
            sequence,
            revisions: encodeLiveSyncRevisions(revisions, dependencies.getDeviceId()),
            changes: dependencies.revisionStore.getChanges().filter((change) =>
                snapshot.m === "confidential" || change.field === "inspection"
            ),
        };
        snapshot.live = live;
        return JSON.stringify(snapshot);
    }

    return { add };
}
