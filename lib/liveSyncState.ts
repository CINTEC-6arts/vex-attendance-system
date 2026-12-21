import type { AccessLevel } from "../src/core";

export type LivePeerSyncState = {
    v: 1;
    deviceId: string;
    deviceName: string;
    eventId: string | null;
    accessLevel: AccessLevel | null;
    proofRequired: boolean;
    datasetHash: string | null;
    inspectionHash: string | null;
    sessionId?: string;
};

export function getLiveSyncDataTier(
    local: LivePeerSyncState,
    remote: LivePeerSyncState,
): AccessLevel | null {
    if (!local.eventId || local.eventId !== remote.eventId || !local.accessLevel || !remote.accessLevel) return null;
    if (local.accessLevel === "confidential" && remote.accessLevel === "confidential"
        && local.datasetHash && local.datasetHash === remote.datasetHash) return "confidential";
    return local.inspectionHash && local.inspectionHash === remote.inspectionHash
        ? "permissive"
        : null;
}
