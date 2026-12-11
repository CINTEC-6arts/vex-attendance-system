export type ChangelogEntry = {
    timestamp: string;
    eventId: string;
    changeType: "attendance" | "inspection" | "team-note" | "student-note" | "student-removal";
    teamCode: string;
    division: string;
    studentName: string;
    previousStatus: string;
    newStatus: string;
    previousNote?: string;
    newNote?: string;
    source: "manual" | "qr-sync" | "live-sync" | "reset";
    deviceId: string;
    deviceName: string;
};

export type ChangelogChange = Omit<ChangelogEntry, "timestamp" | "eventId" | "deviceId" | "deviceName"> & {
    deviceId?: string;
    deviceName?: string;
};

export function createChangelogEntry(
    eventId: string,
    change: ChangelogChange,
    timestamp: Date = new Date(),
    defaultDevice: { id: string; name: string } = { id: "", name: "Unknown device" },
): ChangelogEntry {
    return {
        ...change,
        eventId,
        timestamp: timestamp.toISOString(),
        deviceId: change.deviceId ?? defaultDevice.id,
        deviceName: change.deviceName ?? defaultDevice.name,
    };
}

export function createChangelogCsv(entries: ChangelogEntry[], eventName: string): string {
    const escapeCsv = (value: string): string => `"${value.replace(/"/g, '""')}"`;
    const rows = [
        [
            "event",
            "timestamp",
            "change_type",
            "team_code",
            "division",
            "student_name",
            "previous_status",
            "new_status",
            "device_name",
            "device_id",
            "source",
            "previous_note",
            "new_note",
        ],
        ...entries.map((entry) => [
            eventName,
            entry.timestamp,
            entry.changeType,
            entry.teamCode,
            entry.division,
            entry.studentName,
            entry.previousStatus,
            entry.newStatus,
            entry.deviceName || "Unknown device",
            entry.deviceId || "",
            entry.source,
            entry.previousNote || "",
            entry.newNote || "",
        ]),
    ];
    return `\uFEFF${rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n")}`;
}
