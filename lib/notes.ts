export type NoteEntry = {
    eventId: string;
    teamCode: string;
    division: "ES" | "MS";
    studentName?: string;
    note: string;
    updatedAt: string;
    deviceId: string;
};

export function mergeNoteEntries(
    current: Record<string, NoteEntry>,
    incoming: NoteEntry[],
    eventId: string,
    student: boolean,
): boolean {
    let changed = false;
    incoming.forEach((entry) => {
        if (
            entry.eventId !== eventId
            || !entry.teamCode
            || (entry.division !== "ES" && entry.division !== "MS")
            || typeof entry.note !== "string"
            || entry.note.length > 280
            || !Number.isFinite(Date.parse(entry.updatedAt))
            || !entry.deviceId
            || (student && !entry.studentName)
        ) return;
        const key = student
            ? JSON.stringify([entry.eventId, entry.teamCode, entry.division, entry.studentName])
            : JSON.stringify([entry.eventId, entry.teamCode, entry.division]);
        const existing = current[key];
        const incomingTime = Date.parse(entry.updatedAt);
        const existingTime = existing ? Date.parse(existing.updatedAt) : -1;
        if (existing && (incomingTime < existingTime
            || (incomingTime === existingTime && entry.deviceId <= existing.deviceId))) return;
        current[key] = entry;
        changed = true;
    });
    return changed;
}
