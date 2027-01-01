import type * as core from "#src/core";
import { isRemovedStudentIndices, isSyncDevice, isSyncNotes } from "#lib/syncTypes";
import {
    compareLiveSyncRevisions,
    hasLiveSyncCausalPath,
    type LiveSyncChange,
    type LiveSyncStatusRevisions,
} from "#lib/liveSyncRevision";
import type { BrowserLiveRevisionStore } from "#src/sync/live/shared/revisionStore";
import type { SyncConflictReviewController } from "#src/sync/snapshot/conflictReview";

type RevisionStore = Pick<
    BrowserLiveRevisionStore,
    | "synchronize"
    | "getRevision"
    | "getChanges"
    | "mergeIncomingChanges"
    | "acceptIncomingRevision"
    | "markObserved"
    | "persist"
>;

export type SyncPayloadApplicationDependencies = {
    revisionStore: RevisionStore;
    conflictReview: SyncConflictReviewController;
    getEventId(): string;
    getAccessLevel(): core.AccessLevel | null;
    getRecords(): core.RecordEntry[];
    getDatasetHash(): Promise<string>;
    getInspectionDatasetHash(): Promise<string>;
    requireConfidentialAccess(): void;
    getSnapshotRevisions(payload: core.ParsedSyncPayload): LiveSyncStatusRevisions;
    getSnapshotChanges(payload: core.ParsedSyncPayload): LiveSyncChange[];
    applyLiveInspectionStatuses(
        value: string | undefined,
        revisions: LiveSyncStatusRevisions["inspection"],
        preserveNotInspected: boolean,
        sourceDevice: core.SyncDevice,
    ): void;
    applyLiveRemovedStudents(
        indices: number[],
        revisions: LiveSyncStatusRevisions["removedStudents"],
        sourceDevice: core.SyncDevice,
    ): void;
    applyInspectionStatuses(
        value: string | undefined,
        source: "qr-sync" | "live-sync",
        sourceDevice: core.SyncDevice,
        preserveNotInspected: boolean,
    ): void;
    mergeEventNotes(
        notes: core.SyncNotes,
        source: "qr-sync" | "live-sync",
        sourceDevice: core.SyncDevice,
    ): void;
    mergeRemovedStudentIndices(
        indices: number[],
        source: "qr-sync" | "live-sync",
        sourceDevice: core.SyncDevice,
    ): void;
    decodePackedStatuses(value: string): Array<[number, core.AttendanceStatus]>;
    isAttendanceStatus(value: unknown): value is core.AttendanceStatus;
    getUnprocessedStatus(): core.AttendanceStatus;
    attendanceStatuses: core.AttendanceStatus[];
    getAttendanceStatus(record: core.RecordEntry): core.AttendanceStatus;
    setAttendanceStatus(
        record: core.RecordEntry,
        status: core.AttendanceStatus,
        source: "qr-sync" | "live-sync",
        sourceDevice: core.SyncDevice,
    ): void;
    saveAttendance(): void;
    renderPreservingScroll(): void;
    refreshSyncQr(): Promise<void>;
    setSyncMessage(message: string): void;
};

export function createSyncPayloadApplier(dependencies: SyncPayloadApplicationDependencies) {
    async function apply(
        raw: string,
        liveInitial: boolean = false,
        live: boolean = false,
        isCurrent: () => boolean = () => true,
    ): Promise<void> {
        const payload = JSON.parse(raw) as core.ParsedSyncPayload;
        if (
            payload.v !== 6
            || (payload.m !== "confidential" && payload.m !== "permissive")
            || payload.e !== dependencies.getEventId()
            || typeof payload.h !== "string"
            || typeof payload.s !== "string"
            || (payload.i !== undefined && typeof payload.i !== "string")
            || !isRemovedStudentIndices(payload.r, dependencies.getRecords().length)
            || !isSyncDevice(payload.d)
            || !isSyncNotes(payload.n)
        ) {
            throw new Error("This QR code is not valid for the selected event.");
        }
        const accessLevel = dependencies.getAccessLevel();
        if (!accessLevel) throw new Error("Enter an event password before syncing.");
        if (accessLevel === "permissive" && payload.m !== "permissive") {
            throw new Error("Permissive access can only receive inspection and team-note syncs.");
        }
        if (payload.m === "permissive"
            && (payload.s !== "" || payload.r.length > 0 || payload.n.students.length > 0)) {
            throw new Error("This permissive sync contains restricted attendance or student data.");
        }
        const expectedHash = payload.m === "permissive"
            ? await dependencies.getInspectionDatasetHash()
            : await dependencies.getDatasetHash();
        if (!isCurrent()) return;
        if (payload.h !== expectedHash) {
            throw new Error(payload.m === "permissive"
                ? "The inspection data fingerprint does not match this device."
                : "The data.csv fingerprint does not match this device.");
        }
        if (payload.m === "permissive") {
            const source = live ? "live-sync" : "qr-sync";
            const incomingRevisions = live ? dependencies.getSnapshotRevisions(payload) : null;
            const incomingChanges = live ? dependencies.getSnapshotChanges(payload) : [];
            if (live) {
                dependencies.revisionStore.synchronize();
                dependencies.revisionStore.mergeIncomingChanges(incomingChanges);
                dependencies.applyLiveInspectionStatuses(
                    payload.i,
                    incomingRevisions!.inspection,
                    liveInitial,
                    payload.d,
                );
                dependencies.revisionStore.markObserved();
                dependencies.revisionStore.persist();
            } else {
                dependencies.applyInspectionStatuses(payload.i, source, payload.d, liveInitial);
            }
            dependencies.mergeEventNotes(payload.n, source, payload.d);
            dependencies.renderPreservingScroll();
            if (!live) {
                await dependencies.refreshSyncQr();
                dependencies.setSyncMessage(payload.i === undefined
                    ? "Team notes synced. Share or scan the updated QR code."
                    : "Inspection statuses and team notes synced. Share or scan the updated QR code.");
            }
            return;
        }
        dependencies.requireConfidentialAccess();
        const sourceDevice = payload.d;
        const source = live ? "live-sync" : "qr-sync";
        const incomingRevisions = live ? dependencies.getSnapshotRevisions(payload) : null;
        const incomingChanges = live ? dependencies.getSnapshotChanges(payload) : [];
        if (live) {
            dependencies.revisionStore.synchronize();
            dependencies.revisionStore.mergeIncomingChanges(incomingChanges);
        }
        const knownChanges = live ? dependencies.revisionStore.getChanges() : [];
        dependencies.mergeEventNotes(payload.n, source, sourceDevice);
        if (live) {
            dependencies.applyLiveRemovedStudents(
                payload.r,
                incomingRevisions!.removedStudents,
                sourceDevice,
            );
            dependencies.applyLiveInspectionStatuses(
                payload.i,
                incomingRevisions!.inspection,
                liveInitial,
                sourceDevice,
            );
        } else {
            dependencies.mergeRemovedStudentIndices(payload.r, source, sourceDevice);
            dependencies.applyInspectionStatuses(payload.i, source, sourceDevice, liveInitial);
        }
        dependencies.conflictReview.clear();
        const importedCounts = new Map<core.AttendanceStatus, number>(
            dependencies.attendanceStatuses.map((status) => [status, 0]),
        );
        const statuses = dependencies.decodePackedStatuses(payload.s);
        const records = dependencies.getRecords();
        const incomingStatuses = new Map<number, core.AttendanceStatus>(
            records.map((_, index) => [index, dependencies.getUnprocessedStatus()]),
        );
        statuses.forEach(([index, status]) => {
            if (records[index] && dependencies.isAttendanceStatus(status)) {
                incomingStatuses.set(index, status);
            }
        });
        const statusEntries = live
            ? records.map((_, index) => [
                index,
                incomingStatuses.get(index) || dependencies.getUnprocessedStatus(),
            ] as [number, core.AttendanceStatus])
            : statuses;
        statusEntries.forEach((entry) => {
            if (!Array.isArray(entry)
                || typeof entry[0] !== "number"
                || !dependencies.isAttendanceStatus(entry[1])
                || !records[entry[0]]) return;
            const record = records[entry[0]];
            const incoming = entry[1];
            const local = dependencies.getAttendanceStatus(record);
            if (local !== dependencies.getUnprocessedStatus() && local !== incoming) {
                if (!live) {
                    dependencies.conflictReview.add(record, incoming, sourceDevice);
                    return;
                }
            }
            if (live) {
                const currentRevision = dependencies.revisionStore.getRevision("attendance", entry[0]);
                const incomingRevision = incomingRevisions!.attendance[entry[0]];
                if (!incomingRevision) {
                    throw new Error("This live sync contains invalid attendance revisions.");
                }
                const hasCausalRelation = hasLiveSyncCausalPath(
                    knownChanges,
                    "attendance",
                    entry[0],
                    currentRevision,
                    incomingRevision,
                ) || hasLiveSyncCausalPath(
                    knownChanges,
                    "attendance",
                    entry[0],
                    incomingRevision,
                    currentRevision,
                );
                const trackedConflict = local !== incoming
                    && currentRevision.counter > 0
                    && incomingRevision.counter > 0
                    && !hasCausalRelation;
                const hasIncomingOperation = incomingChanges.some((change) =>
                    change.field === "attendance"
                    && change.index === entry[0]
                    && compareLiveSyncRevisions(change.revision, incomingRevision) === 0
                );
                const legacyInitialConflict = liveInitial
                    && local !== incoming
                    && !hasIncomingOperation;
                if (trackedConflict || legacyInitialConflict) {
                    dependencies.conflictReview.add(record, incoming, sourceDevice, "live-sync");
                    return;
                }
                if (compareLiveSyncRevisions(incomingRevision, currentRevision) <= 0) return;
                dependencies.revisionStore.acceptIncomingRevision(
                    "attendance",
                    entry[0],
                    incomingRevision,
                );
            }
            dependencies.setAttendanceStatus(record, incoming, source, sourceDevice);
            importedCounts.set(incoming, (importedCounts.get(incoming) || 0) + 1);
        });
        dependencies.saveAttendance();
        if (live) {
            dependencies.revisionStore.markObserved();
            dependencies.revisionStore.persist();
        }
        dependencies.renderPreservingScroll();
        const importedCount = [...importedCounts.values()].reduce((total, count) => total + count, 0);
        if (!live) {
            await dependencies.refreshSyncQr();
            dependencies.setSyncMessage(dependencies.conflictReview.hasConflicts()
                ? "Review the flagged differences before applying them."
                : "Ready to scan or share the updated QR code.");
        }
        dependencies.conflictReview.render(importedCounts, importedCount, liveInitial);
    }

    return { apply };
}
