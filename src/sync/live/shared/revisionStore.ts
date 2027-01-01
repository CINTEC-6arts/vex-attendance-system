import * as core from "#src/core";
import type {
    LiveSyncChange,
    LiveSyncRevision,
    LiveSyncStatusRevisions,
} from "#lib/liveSyncRevision";
import { isLiveSyncChanges, sameLiveSyncRevision } from "#lib/liveSyncRevision";

export type LiveStatusValues = {
    attendance: core.AttendanceStatus[];
    inspection: core.InspectionStatus[];
    removedStudents: boolean[];
};

type PersistedLiveRevisions = {
    v: 1;
    counter: number;
    attendance: LiveSyncRevision[];
    inspection: LiveSyncRevision[];
    removedStudents: LiveSyncRevision[];
    values: LiveStatusValues;
    changes?: LiveSyncChange[];
};

type RevisionField = keyof LiveSyncStatusRevisions;

function isRevisionList(value: unknown, length: number): value is LiveSyncRevision[] {
    return Array.isArray(value)
        && value.length === length
        && value.every((revision) =>
            Boolean(revision)
            && Number.isSafeInteger(revision.counter)
            && revision.counter >= 0
            && typeof revision.deviceId === "string"
            && revision.deviceId.length > 0
            && revision.deviceId.length <= 128
        );
}

function isAnyRevisionList(value: unknown): value is LiveSyncRevision[] {
    return Array.isArray(value) && value.length <= 100_000 && isRevisionList(value, value.length);
}

function isPersistedLiveStatusValues(
    value: unknown,
    attendanceLength: number,
    inspectionLength: number,
    removedStudentsLength: number,
): value is LiveStatusValues {
    if (!value || typeof value !== "object") return false;
    const values = value as Partial<LiveStatusValues>;
    return Array.isArray(values.attendance)
        && values.attendance.length === attendanceLength
        && values.attendance.every(core.isAttendanceStatus)
        && Array.isArray(values.inspection)
        && values.inspection.length === inspectionLength
        && values.inspection.every((status) =>
            Object.values(core.InspectionStatus).includes(status)
        )
        && Array.isArray(values.removedStudents)
        && values.removedStudents.length === removedStudentsLength
        && values.removedStudents.every((removed) => typeof removed === "boolean");
}

export class BrowserLiveRevisionStore {
    private eventId: string | null = null;
    private counter = 0;
    private revisions: LiveSyncStatusRevisions = {
        attendance: [],
        inspection: [],
        removedStudents: [],
    };
    private persistedValues: LiveStatusValues | null = null;
    private observedValues: LiveStatusValues | null = null;
    private changes: LiveSyncChange[] = [];

    get statusRevisions(): LiveSyncStatusRevisions {
        return this.revisions;
    }

    getRevision(field: RevisionField, index: number): LiveSyncRevision {
        return this.revisions[field][index];
    }

    acceptIncomingRevision(field: RevisionField, index: number, revision: LiveSyncRevision): void {
        this.revisions[field][index] = revision;
        this.counter = Math.max(this.counter, revision.counter);
    }

    getChanges(): LiveSyncChange[] {
        return [...this.changes];
    }

    recordResolution(field: RevisionField, index: number): void {
        const previousRevision = this.revisions[field][index];
        if (!previousRevision) throw new Error("The live-sync conflict target is invalid.");
        this.synchronize();
        const currentRevision = this.revisions[field][index];
        if (!currentRevision) throw new Error("The live-sync conflict target is invalid.");
        if (!sameLiveSyncRevision(previousRevision, currentRevision)) return;
        if (this.counter >= Number.MAX_SAFE_INTEGER) {
            throw new Error("Live-sync revision counter is exhausted.");
        }
        const revision = { counter: ++this.counter, deviceId: core.state.deviceId };
        this.revisions[field][index] = revision;
        this.appendChange({
            id: `${revision.deviceId}:${revision.counter}`,
            field,
            index,
            base: currentRevision,
            revision,
            value: this.currentValues()[field][index] as string | boolean,
        });
        this.persist();
    }

    mergeIncomingChanges(changes: LiveSyncChange[]): void {
        if (!isLiveSyncChanges(changes, {
            attendance: this.revisions.attendance.length,
            inspection: this.revisions.inspection.length,
            removedStudents: this.revisions.removedStudents.length,
        })) {
            throw new Error("The incoming live-sync change history is invalid.");
        }
        changes.forEach((change) => {
            this.appendChange(change);
            this.counter = Math.max(this.counter, change.revision.counter);
        });
        this.persist();
    }

    synchronize(): void {
        const eventId = core.state.eventId;
        if (!eventId) return;
        const values = this.currentValues();
        const key = `vex-live-sync-revisions-v1:${eventId}`;
        const preserveRestrictedRevisions = core.state.accessLevel === "permissive";
        if (this.eventId !== eventId
            || (!preserveRestrictedRevisions && this.revisions.attendance.length !== values.attendance.length)
            || this.revisions.inspection.length !== values.inspection.length
            || (!preserveRestrictedRevisions && this.revisions.removedStudents.length !== values.removedStudents.length)) {
            const stored = this.readPersisted(key, values, preserveRestrictedRevisions);
            this.eventId = eventId;
            this.counter = stored?.counter || 0;
            this.changes = stored?.changes || [];
            this.revisions = {
                attendance: stored?.attendance || values.attendance.map(() => ({
                    counter: 0,
                    deviceId: core.state.deviceId,
                })),
                inspection: stored?.inspection || values.inspection.map(() => ({
                    counter: 0,
                    deviceId: core.state.deviceId,
                })),
                removedStudents: stored?.removedStudents || values.removedStudents.map(() => ({
                    counter: 0,
                    deviceId: core.state.deviceId,
                })),
            };
            this.persistedValues = stored?.values || {
                attendance: [...values.attendance],
                inspection: [...values.inspection],
                removedStudents: [...values.removedStudents],
            };
            [
                ...this.revisions.attendance,
                ...this.revisions.inspection,
                ...this.revisions.removedStudents,
            ].forEach((revision) => {
                this.counter = Math.max(this.counter, revision.counter);
            });
            this.setObservedValues(stored && !preserveRestrictedRevisions ? stored.values : values);
            this.persist();
        }
        if (!this.observedValues) {
            this.setObservedValues(values);
            return;
        }
        if (this.observedValues.attendance.length !== values.attendance.length
            || this.observedValues.removedStudents.length !== values.removedStudents.length) {
            this.setObservedValues(values);
            return;
        }
        const update = <T>(
            field: RevisionField,
            current: T[],
            observed: T[],
            revisions: LiveSyncRevision[],
        ): boolean => {
            let changed = false;
            current.forEach((value, index) => {
                if (value === observed[index]) return;
                if (this.counter >= Number.MAX_SAFE_INTEGER) {
                    throw new Error("Live-sync revision counter is exhausted.");
                }
                const base = revisions[index];
                this.counter += 1;
                const revision = { counter: this.counter, deviceId: core.state.deviceId };
                revisions[index] = revision;
                this.appendChange({
                    id: `${revision.deviceId}:${revision.counter}`,
                    field,
                    index,
                    base,
                    revision,
                    value: value as string | boolean,
                });
                observed[index] = value;
                changed = true;
            });
            return changed;
        };
        const attendanceChanged = preserveRestrictedRevisions
            ? false
            : update("attendance", values.attendance, this.observedValues.attendance, this.revisions.attendance);
        const inspectionChanged = update(
            "inspection",
            values.inspection,
            this.observedValues.inspection,
            this.revisions.inspection,
        );
        const removedStudentsChanged = preserveRestrictedRevisions
            ? false
            : update(
                "removedStudents",
                values.removedStudents,
                this.observedValues.removedStudents,
                this.revisions.removedStudents,
            );
        if (attendanceChanged || inspectionChanged || removedStudentsChanged) this.persist();
    }

    markObserved(): void {
        this.setObservedValues(this.currentValues());
    }

    persist(): void {
        if (!this.eventId) return;
        const currentValues = this.currentValues();
        const values: LiveStatusValues = {
            attendance: currentValues.attendance.length === this.revisions.attendance.length
                ? currentValues.attendance
                : this.persistedValues?.attendance || [],
            inspection: currentValues.inspection,
            removedStudents: currentValues.removedStudents.length === this.revisions.removedStudents.length
                ? currentValues.removedStudents
                : this.persistedValues?.removedStudents || [],
        };
        const state: PersistedLiveRevisions = {
            v: 1,
            counter: this.counter,
            attendance: this.revisions.attendance,
            inspection: this.revisions.inspection,
            removedStudents: this.revisions.removedStudents,
            values,
            changes: this.changes,
        };
        localStorage.setItem(`vex-live-sync-revisions-v1:${this.eventId}`, JSON.stringify(state));
        this.persistedValues = {
            attendance: [...values.attendance],
            inspection: [...values.inspection],
            removedStudents: [...values.removedStudents],
        };
    }

    private currentValues(): LiveStatusValues {
        return {
            attendance: core.state.records.map((record) => core.getAttendanceStatus(record)),
            inspection: core.getEventInspectionTeams().map((team) =>
                core.getTeamInspectionStatus(team.teamCode, team.division)
            ),
            removedStudents: core.state.records.map((record) => core.isStudentRemoved(record)),
        };
    }

    private setObservedValues(values: LiveStatusValues): void {
        this.observedValues = {
            attendance: [...values.attendance],
            inspection: [...values.inspection],
            removedStudents: [...values.removedStudents],
        };
    }

    private appendChange(change: LiveSyncChange): void {
        const existing = this.changes.find((item) => item.id === change.id);
        if (existing) {
            if (existing.field !== change.field
                || existing.index !== change.index
                || !sameLiveSyncRevision(existing.base, change.base)
                || !sameLiveSyncRevision(existing.revision, change.revision)
                || existing.value !== change.value) {
                throw new Error("A live-sync change ID conflicts with previously stored history.");
            }
            return;
        }
        this.changes.push(change);
        if (this.changes.length > 256) this.changes.splice(0, this.changes.length - 256);
    }

    private readPersisted(
        key: string,
        values: LiveStatusValues,
        preserveRestrictedRevisions: boolean,
    ): PersistedLiveRevisions | null {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        try {
            const saved: unknown = JSON.parse(raw);
            if (saved && typeof saved === "object") {
                const state = saved as Partial<PersistedLiveRevisions>;
                const attendance = state.attendance;
                const inspection = state.inspection;
                const removedStudents = state.removedStudents;
                const changes = state.changes;
                const hasNoRestrictedRevisionHistory = Array.isArray(attendance)
                    && attendance.length === 0
                    && Array.isArray(removedStudents)
                    && removedStudents.length === 0;
                if (state.v !== 1 || !Number.isSafeInteger(state.counter) || (state.counter as number) < 0) {
                    localStorage.removeItem(key);
                    core.showErrorPopup("Saved live-sync revisions were invalid and have been cleared.");
                    return null;
                }
                if (preserveRestrictedRevisions) {
                    if (!isAnyRevisionList(attendance) || !isAnyRevisionList(removedStudents)) {
                        localStorage.removeItem(key);
                        core.showErrorPopup("Saved live-sync revisions were invalid and have been cleared.");
                        return null;
                    }
                } else if (!hasNoRestrictedRevisionHistory
                    && (!isRevisionList(attendance, values.attendance.length)
                        || !isRevisionList(removedStudents, values.removedStudents.length))) {
                    localStorage.removeItem(key);
                    core.showErrorPopup("Saved live-sync revisions no longer match this event and have been cleared.");
                    return null;
                }
                if (!isRevisionList(inspection, values.inspection.length)) {
                    localStorage.removeItem(key);
                    core.showErrorPopup("Saved live-sync revisions no longer match this event and have been cleared.");
                    return null;
                }
                if (!isPersistedLiveStatusValues(
                    state.values,
                    hasNoRestrictedRevisionHistory ? 0 : attendance.length,
                    inspection.length,
                    hasNoRestrictedRevisionHistory ? 0 : removedStudents.length,
                )) {
                    localStorage.removeItem(key);
                    core.showErrorPopup("Saved live-sync revision state was invalid and has been cleared.");
                    return null;
                }
                if (changes !== undefined && !isLiveSyncChanges(changes, {
                    attendance: hasNoRestrictedRevisionHistory ? 0 : attendance.length,
                    inspection: inspection.length,
                    removedStudents: hasNoRestrictedRevisionHistory ? 0 : removedStudents.length,
                })) {
                    core.showErrorPopup("Saved live-sync change history was invalid and has been cleared.");
                }
                return {
                    v: 1,
                    counter: state.counter as number,
                    attendance: hasNoRestrictedRevisionHistory
                        ? values.attendance.map(() => ({ counter: 0, deviceId: core.state.deviceId }))
                        : attendance,
                    inspection,
                    removedStudents: hasNoRestrictedRevisionHistory
                        ? values.removedStudents.map(() => ({ counter: 0, deviceId: core.state.deviceId }))
                        : removedStudents,
                    values: hasNoRestrictedRevisionHistory
                        ? {
                            attendance: [...values.attendance],
                            inspection: [...state.values.inspection],
                            removedStudents: [...values.removedStudents],
                        }
                        : state.values,
                    changes: changes !== undefined && isLiveSyncChanges(changes, {
                        attendance: hasNoRestrictedRevisionHistory ? 0 : attendance.length,
                        inspection: inspection.length,
                        removedStudents: hasNoRestrictedRevisionHistory ? 0 : removedStudents.length,
                    }) ? changes : [],
                };
            }
        } catch (revisionError) {
            localStorage.removeItem(key);
            core.showErrorPopup(
                `Saved live-sync revisions could not be read: ${revisionError instanceof Error ? revisionError.message : String(revisionError)
                }`,
            );
            return null;
        }
        localStorage.removeItem(key);
        core.showErrorPopup("Saved live-sync revisions were invalid and have been cleared.");
        return null;
    }
}
