import { expect, test } from "bun:test";
import { isRemovedStudentIndices, isSyncDevice, isSyncNotes } from "#lib/syncTypes";

test("sync device validation accepts supported roles and rejects invalid roles", () => {
    expect(isSyncDevice({ id: "device-1", role: "hub" })).toBe(true);
    expect(isSyncDevice({ id: "device-1", role: "device" })).toBe(true);
    expect(isSyncDevice({ id: "device-1", role: "server" })).toBe(false);
    expect(isSyncDevice(null)).toBe(false);
});

test("sync notes validation checks both note groups and entry fields", () => {
    const note = {
        eventId: "event-1",
        teamCode: "1234",
        division: "ES",
        note: "Ready",
        updatedAt: "2027-01-01T00:00:00.000Z",
        deviceId: "device-1",
    };
    expect(isSyncNotes({ teams: [note], students: [{ ...note, studentName: "Student" }] })).toBe(true);
    expect(isSyncNotes({ teams: [note], students: [] })).toBe(true);
    expect(isSyncNotes({ teams: [{ ...note, division: "HS" }], students: [] })).toBe(false);
    expect(isSyncNotes({ teams: [], students: [{ ...note, studentName: 3 }] })).toBe(false);
    expect(isSyncNotes({ teams: [], students: null })).toBe(false);
});

test("removed-student indices are bounded by the local record count", () => {
    expect(isRemovedStudentIndices([], 2)).toBe(true);
    expect(isRemovedStudentIndices([0, 1], 2)).toBe(true);
    expect(isRemovedStudentIndices([-1], 2)).toBe(false);
    expect(isRemovedStudentIndices([1.5], 2)).toBe(false);
    expect(isRemovedStudentIndices([2], 2)).toBe(false);
    expect(isRemovedStudentIndices("1", 2)).toBe(false);
});
