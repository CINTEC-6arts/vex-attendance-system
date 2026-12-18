import { expect, test } from "bun:test";
import { mergeNoteEntries, type NoteEntry } from "../lib/notes";

const makeNote = (overrides: Partial<NoteEntry> = {}): NoteEntry => ({
    eventId: "event-1",
    teamCode: "1234A",
    division: "ES",
    note: "Bring spare parts",
    updatedAt: "2026-12-10T12:30:00.000Z",
    deviceId: "device-a",
    ...overrides,
});

test("note merge applies newer updates, including blank-note deletion markers", () => {
    const current: Record<string, NoteEntry> = {};
    expect(mergeNoteEntries(current, [makeNote()], "event-1", false)).toBe(true);
    expect(mergeNoteEntries(current, [makeNote({
        note: "",
        updatedAt: "2026-12-10T12:31:00.000Z",
    })], "event-1", false)).toBe(true);
    expect(Object.values(current).map((entry) => entry.note)).toEqual([""]);
});

test("note merge resolves timestamp ties by device ID and rejects invalid entries", () => {
    const original = makeNote();
    const current = { [JSON.stringify(["event-1", "1234A", "ES"])]: original };

    expect(mergeNoteEntries(current, [makeNote({ deviceId: "device-0" })], "event-1", false)).toBe(false);
    expect(mergeNoteEntries(current, [makeNote({ deviceId: "device-z" })], "event-1", false)).toBe(true);
    expect(mergeNoteEntries(current, [
        makeNote({ eventId: "other-event" }),
        makeNote({ note: "x".repeat(281) }),
    ], "event-1", false)).toBe(false);
});

test("student notes are keyed separately and require a student name", () => {
    const current: Record<string, NoteEntry> = {};
    expect(mergeNoteEntries(current, [makeNote()], "event-1", true)).toBe(false);
    expect(mergeNoteEntries(current, [makeNote({ studentName: "Alex" })], "event-1", true)).toBe(true);
    expect(Object.keys(current)).toEqual([JSON.stringify(["event-1", "1234A", "ES", "Alex"])]);
});
