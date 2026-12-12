import type { LiveSyncRevision } from "../src/core";

export function compareLiveSyncRevisions(
    left: LiveSyncRevision,
    right: LiveSyncRevision,
): number {
    if (left.counter !== right.counter) return left.counter - right.counter;
    if (left.deviceId === right.deviceId) return 0;
    return left.deviceId < right.deviceId ? -1 : 1;
}
