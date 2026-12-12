import { expect, test } from "bun:test";
import { createPermissiveLiveSnapshot } from "./liveSyncPayload";
import type { SyncPayload } from "../src/core";

test("permissive live snapshots retain inspection data and exclude confidential fields", () => {
    const payload: SyncPayload = {
        v: 6,
        m: "confidential",
        e: "event",
        h: "full-data-hash",
        s: "attendance",
        i: "inspection",
        r: [1],
        d: { id: "device", role: "hub" },
        live: {
            sequence: 12,
            revisions: {
                devices: ["attendance-device", "inspection-device", "removed-device"],
                attendance: [[0, 4, 0]],
                inspection: [[0, 5, 1]],
                removedStudents: [[1, 6, 2]],
            },
        },
        n: {
            teams: [{
                eventId: "event",
                teamCode: "1",
                division: "ES",
                note: "Team note",
                updatedAt: "2026-01-01T00:00:00.000Z",
                deviceId: "device",
            }],
            students: [{
                eventId: "event",
                teamCode: "1",
                division: "ES",
                studentName: "Student",
                note: "Student note",
                updatedAt: "2026-01-01T00:00:00.000Z",
                deviceId: "device",
            }],
        },
    };

    expect(createPermissiveLiveSnapshot(payload, "inspection-hash")).toEqual({
        v: 6,
        m: "permissive",
        e: "event",
        h: "inspection-hash",
        s: "",
        i: "inspection",
        r: [],
        d: { id: "device", role: "hub" },
        live: {
            sequence: 12,
            revisions: {
                devices: ["inspection-device"],
                attendance: [],
                inspection: [[0, 5, 0]],
                removedStudents: [],
            },
        },
        n: { teams: payload.n.teams, students: [] },
    });
});
