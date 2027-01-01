import type * as core from "#src/core";
import { compareLiveSyncRevisions, type LiveSyncStatusRevisions } from "#lib/liveSyncRevision";
import { isRemovedStudentIndices, isSyncDevice, isSyncNotes } from "#lib/syncTypes";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { BrowserLiveRevisionStore } from "#src/sync/live/shared/revisionStore";

type RevisionStore = Pick<
    BrowserLiveRevisionStore,
    "synchronize" | "getRevision" | "acceptIncomingRevision" | "markObserved" | "persist"
>;

export type LiveSnapshotApplicationDependencies = {
    clientState: Pick<ClientLiveSyncState, "awaitingConflictResolution">;
    revisionStore: RevisionStore;
    getEventId(): string;
    getRecords(): core.RecordEntry[];
    requireConfidentialAccess(): void;
    getDatasetHash(): Promise<string>;
    mergeEventNotes(notes: core.SyncNotes, sourceDevice: core.SyncDevice): void;
    getSnapshotRevisions(payload: core.ParsedSyncPayload): LiveSyncStatusRevisions;
    applyRemovedStudents(
        indices: number[],
        revisions: LiveSyncStatusRevisions["removedStudents"],
        sourceDevice: core.SyncDevice,
    ): void;
    applyInspectionStatuses(
        value: string | undefined,
        revisions: LiveSyncStatusRevisions["inspection"],
        preserveNotInspected: boolean,
        sourceDevice: core.SyncDevice,
    ): void;
    decodePackedStatuses(value: string): Array<[number, core.AttendanceStatus]>;
    isAttendanceStatus(value: unknown): value is core.AttendanceStatus;
    getUnprocessedStatus(): core.AttendanceStatus;
    getAttendanceStatus(record: core.RecordEntry): core.AttendanceStatus;
    setAttendanceStatus(record: core.RecordEntry, status: core.AttendanceStatus, sourceDevice: core.SyncDevice): void;
    saveAttendance(): void;
    renderPreservingScroll(): void;
    setPendingConflictMessage(message: string): void;
    isPendingConflictDialogOpen(): boolean;
    showPendingConflictDialog(): void;
    closePendingConflictDialog(): void;
    showSyncToast(message: string, hasOverrides: boolean): void;
};

export function createLiveSnapshotApplier(dependencies: LiveSnapshotApplicationDependencies) {
    async function apply(
        raw: string,
        showChanges: boolean = true,
        initialGuest: boolean = false,
        isCurrent: () => boolean = () => true,
    ): Promise<void> {
        dependencies.requireConfidentialAccess();
        const payload = JSON.parse(raw) as core.ParsedSyncPayload;
        if (
            payload.v !== 6
            || payload.m !== "confidential"
            || payload.e !== dependencies.getEventId()
            || typeof payload.h !== "string"
            || typeof payload.s !== "string"
            || (payload.i !== undefined && typeof payload.i !== "string")
            || !isRemovedStudentIndices(payload.r, dependencies.getRecords().length)
            || !isSyncDevice(payload.d)
            || !isSyncNotes(payload.n)
        ) {
            throw new Error("This live sync snapshot is not valid for the selected event.");
        }
        const sourceDevice = payload.d;
        const incomingRevisions = dependencies.getSnapshotRevisions(payload);
        const { revisionStore } = dependencies;
        revisionStore.synchronize();
        if (payload.h !== await dependencies.getDatasetHash()) {
            throw new Error("The live sync data.csv fingerprint does not match this device.");
        }
        if (!isCurrent()) return;
        const records = dependencies.getRecords();
        dependencies.mergeEventNotes(payload.n, sourceDevice);
        dependencies.applyRemovedStudents(payload.r, incomingRevisions.removedStudents, sourceDevice);
        dependencies.applyInspectionStatuses(
            payload.i,
            incomingRevisions.inspection,
            initialGuest,
            sourceDevice,
        );

        const statuses = dependencies.decodePackedStatuses(payload.s);
        const overridden: string[] = [];
        const incomingStatuses = new Map<number, core.AttendanceStatus>();
        records.forEach((_, index) => incomingStatuses.set(index, dependencies.getUnprocessedStatus()));
        statuses.forEach((entry) => {
            if (Array.isArray(entry)
                && typeof entry[0] === "number"
                && dependencies.isAttendanceStatus(entry[1])) {
                incomingStatuses.set(entry[0], entry[1]);
            }
        });

        records.forEach((record, index) => {
            const incoming = incomingStatuses.get(index) || dependencies.getUnprocessedStatus();
            const local = dependencies.getAttendanceStatus(record);
            const incomingRevision = incomingRevisions.attendance[index];
            if (!incomingRevision) throw new Error("This live sync contains invalid attendance revisions.");
            if (compareLiveSyncRevisions(incomingRevision, revisionStore.getRevision("attendance", index)) <= 0) return;
            if (initialGuest && local !== incoming) {
                overridden.push(`${record.name}: ${local} -> ${incoming}`);
                return;
            }
            if (local !== incoming) {
                overridden.push(`${record.name}: ${local} -> ${incoming}`);
            }
            revisionStore.acceptIncomingRevision("attendance", index, incomingRevision);
            dependencies.setAttendanceStatus(record, incoming, sourceDevice);
        });

        revisionStore.markObserved();
        revisionStore.persist();
        dependencies.saveAttendance();
        dependencies.renderPreservingScroll();

        if (!showChanges) return;

        if (initialGuest && overridden.length > 0) {
            dependencies.clientState.awaitingConflictResolution = true;
            dependencies.setPendingConflictMessage(
                `${overridden.length} conflicting status${overridden.length === 1 ? "" : "es"} are waiting for the host to resolve.`,
            );
            if (!dependencies.isPendingConflictDialogOpen()) dependencies.showPendingConflictDialog();
            return;
        }

        if (!initialGuest && dependencies.clientState.awaitingConflictResolution) {
            dependencies.clientState.awaitingConflictResolution = false;
            if (dependencies.isPendingConflictDialogOpen()) dependencies.closePendingConflictDialog();
        }

        if (overridden.length > 0) {
            dependencies.showSyncToast(`${overridden.length} status${overridden.length === 1 ? "" : "es"} overridden`, true);
        }
    }

    return { apply };
}
