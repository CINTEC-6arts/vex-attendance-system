import * as core from "#src/core";
import { packInspectionStatuses, unpackInspectionStatuses } from "#lib/inspectionSync";

export async function createSyncPayload(deviceRole: core.SyncDevice["role"]): Promise<string> {
    if (!core.state.accessLevel) throw new Error("Enter an event password before syncing.");
    if (!core.state.eventId) throw new Error("Select an event before syncing.");
    if (core.state.accessLevel === "confidential" && !core.state.records.length) {
        throw new Error("Select an event before syncing.");
    }
    if (core.state.accessLevel === "permissive" && !core.state.teams.length) {
        throw new Error("Select an event before syncing team notes.");
    }
    const bytes = new Uint8Array(Math.ceil(core.state.records.length / 4));
    if (core.state.accessLevel === "confidential") {
        core.state.records.forEach((record, index) => {
            const statusCode = core.statusCodes[core.getAttendanceStatus(record)];
            bytes[Math.floor(index / 4)] |= statusCode << ((index % 4) * 2);
        });
    }
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    const packedStatuses = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const payload: core.SyncPayload = {
        v: 6,
        m: core.state.accessLevel,
        e: core.state.eventId,
        h: core.state.accessLevel === "confidential"
            ? await core.getDatasetHash()
            : await core.getInspectionDatasetHash(),
        s: core.state.accessLevel === "confidential" ? packedStatuses : "",
        i: encodeInspectionStatuses(),
        r: core.state.accessLevel === "confidential" ? core.getRemovedStudentIndices() : [],
        d: {
            id: core.state.deviceId,
            role: deviceRole,
        },
        n: core.getEventNotes(),
    };
    return JSON.stringify(payload);
}

export function decodePackedStatuses(value: string): Array<[number, core.AttendanceStatus]> {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const requiredBytes = Math.ceil(core.state.records.length / 4);
    if (binary.length < requiredBytes) throw new Error("This QR code does not contain all attendance statuses.");
    const statuses: Array<[number, core.AttendanceStatus]> = [];
    core.state.records.forEach((_, index) => {
        const statusCode = binary.charCodeAt(Math.floor(index / 4)) >> ((index % 4) * 2) & 3;
        const status = core.codeStatuses[statusCode];
        if (status !== core.AttendanceStatus.UNPROCESSED) statuses.push([index, status]);
    });
    return statuses;
}

export const inspectionStatusCodes: core.InspectionStatus[] = [
    core.InspectionStatus.NOT_INSPECTED,
    core.InspectionStatus.PARTIALLY_INSPECTED,
    core.InspectionStatus.INSPECTED,
];

function encodeInspectionStatuses(): string {
    const teams = core.getEventInspectionTeams();
    const statusCodes = teams.map((team) =>
        inspectionStatusCodes.indexOf(core.getTeamInspectionStatus(team.teamCode, team.division))
    );
    return packInspectionStatuses(statusCodes);
}

export function applyInspectionStatuses(
    value: string | undefined,
    source: "qr-sync" | "live-sync",
    sourceDevice: core.SyncDevice,
    preserveNotInspected: boolean = false,
): void {
    if (value === undefined) return;
    const teams = core.getEventInspectionTeams();
    const statusCodes = unpackInspectionStatuses(value, teams.length);
    const statuses = teams.map((team, index) => {
        const status = inspectionStatusCodes[statusCodes[index]];
        if (!status) throw new Error("This sync payload contains an invalid inspection status.");
        return { team, status };
    });
    let changed = false;
    statuses.forEach(({ team, status }) => {
        if (preserveNotInspected && status === core.InspectionStatus.NOT_INSPECTED) return;
        if (core.getTeamInspectionStatus(team.teamCode, team.division) === status) return;
        core.setInspectionStatus(team.teamCode, team.division, status, source, sourceDevice);
        changed = true;
    });
    if (changed) core.saveInspection();
}
