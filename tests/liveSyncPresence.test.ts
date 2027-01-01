import { expect, test } from "bun:test";
import { countRecentLiveSyncHeartbeats } from "#lib/liveSyncPresence";

test("live device presence counts only recent heartbeats", () => {
    expect(countRecentLiveSyncHeartbeats([9_500, 9_001, 9_000, null], 10_000, 1_000)).toBe(2);
});
