import { expect, test } from "bun:test";
import { compareLiveSyncRevisions } from "./liveSyncRevision";

test("live sync revisions order later logical updates first", () => {
    expect(compareLiveSyncRevisions(
        { counter: 8, deviceId: "device-a" },
        { counter: 7, deviceId: "device-z" },
    )).toBeGreaterThan(0);
});

test("concurrent live sync revisions use a stable device ID tie-break", () => {
    const left = { counter: 4, deviceId: "device-a" };
    const right = { counter: 4, deviceId: "device-b" };

    expect(compareLiveSyncRevisions(left, right)).toBeLessThan(0);
    expect(compareLiveSyncRevisions(right, left)).toBeGreaterThan(0);
    expect(compareLiveSyncRevisions(left, left)).toBe(0);
});
