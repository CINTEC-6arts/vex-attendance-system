export type LiveSyncRevision = {
    counter: number;
    deviceId: string;
};

export type LiveSyncRevisionEntry = [index: number, counter: number, deviceIndex: number];

export type LiveSyncChangeField = "attendance" | "inspection" | "removedStudents";

export type LiveSyncChange = {
    id: string;
    field: LiveSyncChangeField;
    index: number;
    base: LiveSyncRevision;
    revision: LiveSyncRevision;
    value: string | boolean;
};

export type LiveSyncRevisions = {
    defaultDeviceId: string;
    devices: string[];
    attendance: LiveSyncRevisionEntry[];
    inspection: LiveSyncRevisionEntry[];
    removedStudents: LiveSyncRevisionEntry[];
};

export type LiveSyncMetadata = {
    sequence: number;
    revisions: LiveSyncRevisions;
    changes?: LiveSyncChange[];
};

export type LiveSyncStatusRevisions = {
    attendance: LiveSyncRevision[];
    inspection: LiveSyncRevision[];
    removedStudents: LiveSyncRevision[];
};

export function isLiveSyncMetadata(
    value: unknown,
    lengths: { attendance: number; inspection: number; removedStudents: number },
): value is LiveSyncMetadata {
    if (!value || typeof value !== "object") return false;
    const metadata = value as Partial<LiveSyncMetadata>;
    const revisions = metadata.revisions;
    if (!Number.isSafeInteger(metadata.sequence) || (metadata.sequence as number) < 1
        || !revisions || typeof revisions !== "object"
        || typeof revisions.defaultDeviceId !== "string"
        || !revisions.defaultDeviceId
        || revisions.defaultDeviceId.length > 128
        || !Array.isArray(revisions.devices)
        || !revisions.devices.every((deviceId) =>
            typeof deviceId === "string" && deviceId.length > 0 && deviceId.length <= 128
        )) return false;
    return (metadata.changes === undefined || isLiveSyncChanges(metadata.changes, lengths))
        && isLiveSyncRevisionEntries(revisions.attendance, lengths.attendance, revisions.devices.length)
        && isLiveSyncRevisionEntries(revisions.inspection, lengths.inspection, revisions.devices.length)
        && isLiveSyncRevisionEntries(revisions.removedStudents, lengths.removedStudents, revisions.devices.length);
}

export function isLiveSyncChanges(
    value: unknown,
    lengths: { attendance: number; inspection: number; removedStudents: number },
): value is LiveSyncChange[] {
    if (!Array.isArray(value) || value.length > 256) return false;
    const seen = new Set<string>();
    return value.every((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const change = entry as Partial<LiveSyncChange>;
        if ((change.field !== "attendance"
            && change.field !== "inspection"
            && change.field !== "removedStudents")
            || !Number.isSafeInteger(change.index)
            || (change.index as number) < 0
            || (change.index as number) >= lengths[change.field]
            || typeof change.id !== "string"
            || change.id.length > 256
            || !isLiveSyncRevision(change.base)
            || !isLiveSyncRevision(change.revision)
            || change.revision.counter <= change.base.counter
            || change.id !== `${change.revision.deviceId}:${change.revision.counter}`
            || seen.has(change.id)) return false;
        if (change.field === "removedStudents") {
            if (typeof change.value !== "boolean") return false;
        } else {
            const validValues = change.field === "attendance"
                ? ["unprocessed", "present", "absent", "flagged"]
                : ["inspected", "partially-inspected", "not-inspected"];
            if (typeof change.value !== "string" || !validValues.includes(change.value)) return false;
        }
        seen.add(change.id);
        return true;
    });
}

function isLiveSyncRevision(value: unknown): value is LiveSyncRevision {
    if (!value || typeof value !== "object") return false;
    const revision = value as Partial<LiveSyncRevision>;
    return Number.isSafeInteger(revision.counter)
        && (revision.counter as number) >= 0
        && typeof revision.deviceId === "string"
        && revision.deviceId.length > 0
        && revision.deviceId.length <= 128;
}

export function sameLiveSyncRevision(left: LiveSyncRevision, right: LiveSyncRevision): boolean {
    return left.counter === right.counter && left.deviceId === right.deviceId;
}

export function hasLiveSyncCausalPath(
    changes: LiveSyncChange[],
    field: LiveSyncChangeField,
    index: number,
    from: LiveSyncRevision,
    to: LiveSyncRevision,
): boolean {
    if (sameLiveSyncRevision(from, to)) return true;
    const pending = [from];
    const visited = new Set([`${from.counter}:${from.deviceId}`]);
    while (pending.length > 0) {
        const current = pending.shift()!;
        for (const change of changes) {
            if (change.field !== field
                || change.index !== index
                || !sameLiveSyncRevision(change.base, current)) continue;
            if (sameLiveSyncRevision(change.revision, to)) return true;
            const key = `${change.revision.counter}:${change.revision.deviceId}`;
            if (visited.has(key)) continue;
            visited.add(key);
            pending.push(change.revision);
        }
    }
    return false;
}

function isLiveSyncRevisionEntries(
    value: unknown,
    itemCount: number,
    deviceCount: number,
): value is LiveSyncMetadata["revisions"]["attendance"] {
    if (!Array.isArray(value)) return false;
    const seen = new Set<number>();
    return value.every((entry) => {
        if (!Array.isArray(entry) || entry.length !== 3) return false;
        const [index, counter, deviceIndex] = entry;
        if (!Number.isSafeInteger(index) || index < 0 || index >= itemCount
            || !Number.isSafeInteger(counter) || counter < 0
            || !Number.isSafeInteger(deviceIndex) || deviceIndex < 0 || deviceIndex >= deviceCount
            || seen.has(index)) return false;
        seen.add(index);
        return true;
    });
}

export function compareLiveSyncRevisions(left: LiveSyncRevision, right: LiveSyncRevision): number {
    if (left.counter !== right.counter) return left.counter - right.counter;
    if (left.deviceId === right.deviceId) return 0;
    return left.deviceId < right.deviceId ? -1 : 1;
}

export function encodeLiveSyncRevisions(
    revisions: LiveSyncStatusRevisions,
    preferredDefaultDeviceId: string,
): LiveSyncRevisions {
    const baselineCounts = new Map<string, number>();
    [
        ...revisions.attendance,
        ...revisions.inspection,
        ...revisions.removedStudents,
    ].forEach((revision) => {
        if (revision.counter === 0) {
            baselineCounts.set(revision.deviceId, (baselineCounts.get(revision.deviceId) || 0) + 1);
        }
    });
    const defaultDeviceId = [...baselineCounts.entries()]
        .sort(([leftId, leftCount], [rightId, rightCount]) =>
            rightCount - leftCount
            || Number(rightId === preferredDefaultDeviceId) - Number(leftId === preferredDefaultDeviceId)
            || (leftId < rightId ? -1 : leftId > rightId ? 1 : 0)
        )[0]?.[0] || preferredDefaultDeviceId;
    const devices: string[] = [];
    const deviceIndices = new Map<string, number>();
    const encode = (items: LiveSyncRevision[]): LiveSyncRevisionEntry[] =>
        items.flatMap((revision, index) => {
            if (revision.counter === 0 && revision.deviceId === defaultDeviceId) return [];
            let deviceIndex = deviceIndices.get(revision.deviceId);
            if (deviceIndex === undefined) {
                deviceIndex = devices.length;
                devices.push(revision.deviceId);
                deviceIndices.set(revision.deviceId, deviceIndex);
            }
            return [[index, revision.counter, deviceIndex] as LiveSyncRevisionEntry];
        });
    return {
        defaultDeviceId,
        devices,
        attendance: encode(revisions.attendance),
        inspection: encode(revisions.inspection),
        removedStudents: encode(revisions.removedStudents),
    };
}

export function decodeLiveSyncRevisions(
    revisions: LiveSyncRevisions,
    lengths: { attendance: number; inspection: number; removedStudents: number },
): LiveSyncStatusRevisions {
    const decode = (entries: LiveSyncRevisionEntry[], length: number): LiveSyncRevision[] => {
        const decoded = Array.from(
            { length },
            () => ({ counter: 0, deviceId: revisions.defaultDeviceId }),
        );
        entries.forEach(([index, counter, deviceIndex]) => {
            decoded[index] = { counter, deviceId: revisions.devices[deviceIndex] };
        });
        return decoded;
    };
    return {
        attendance: decode(revisions.attendance, lengths.attendance),
        inspection: decode(revisions.inspection, lengths.inspection),
        removedStudents: decode(revisions.removedStudents, lengths.removedStudents),
    };
}
