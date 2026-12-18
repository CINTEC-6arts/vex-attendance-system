import { expect, test } from "bun:test";
import { createPermissiveLiveSnapshot } from "../lib/liveSyncPayload";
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
        n: { teams: payload.n.teams, students: [] },
    });
});
