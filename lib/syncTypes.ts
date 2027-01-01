import type { LiveSyncMetadata } from "#lib/liveSyncRevision";
import type { NoteEntry } from "#lib/notes";

export type AccessLevel = "confidential" | "permissive";
export type SyncNotes = {
    teams: NoteEntry[];
    students: NoteEntry[];
};
export type SyncDevice = {
    id: string;
    role: "hub" | "device";
};
export type SyncPayload = {
    v: 6;
    m: AccessLevel;
    e: string;
    h: string;
    s: string;
    i: string;
    r: number[];
    d: SyncDevice;
    n: SyncNotes;
    live?: LiveSyncMetadata;
};
export type ParsedSyncPayload = {
    v?: 6;
    m?: AccessLevel;
    e?: string;
    h?: string;
    s?: string;
    i?: string;
    r?: number[];
    d?: SyncDevice;
    n?: SyncNotes;
    live?: LiveSyncMetadata;
};

export function isSyncDevice(value: unknown): value is SyncDevice {
    if (!value || typeof value !== "object") return false;
    const device = value as { id?: unknown; role?: unknown };
    return typeof device.id === "string"
        && (device.role === "hub" || device.role === "device");
}

export function isSyncNotes(value: unknown): value is SyncNotes {
    if (!value || typeof value !== "object") return false;
    const notes = value as { teams?: unknown; students?: unknown };
    const isEntry = (entry: unknown): entry is NoteEntry => {
        if (!entry || typeof entry !== "object") return false;
        const note = entry as Partial<NoteEntry>;
        return typeof note.eventId === "string"
            && typeof note.teamCode === "string"
            && (note.division === "ES" || note.division === "MS")
            && typeof note.note === "string"
            && typeof note.updatedAt === "string"
            && typeof note.deviceId === "string"
            && (note.studentName === undefined || typeof note.studentName === "string");
    };
    return Array.isArray(notes.teams)
        && notes.teams.every(isEntry)
        && Array.isArray(notes.students)
        && notes.students.every(isEntry);
}

export function isRemovedStudentIndices(value: unknown, recordCount: number): value is number[] {
    return Array.isArray(value)
        && value.every((index) =>
            typeof index === "number"
            && Number.isInteger(index)
            && index >= 0
            && index < recordCount
        );
}
