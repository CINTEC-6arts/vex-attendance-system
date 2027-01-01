import type { AccessLevel } from "#lib/syncTypes";

export type LivePeerSyncState = {
    v: 1;
    deviceId: string;
    eventId: string | null;
    accessLevel: AccessLevel | null;
    proofRequired: boolean;
    datasetHash: string | null;
    inspectionHash: string | null;
    sessionId?: string;
};

export function isLivePeerSyncState(value: unknown): value is LivePeerSyncState {
    if (!value || typeof value !== "object") return false;
    const state = value as Partial<LivePeerSyncState>;
    return state.v === 1
        && typeof state.deviceId === "string"
        && state.deviceId.length > 0
        && state.deviceId.length <= 128
        && (state.eventId === null || typeof state.eventId === "string")
        && (state.eventId === null || state.eventId.length <= 128)
        && (state.accessLevel === null || state.accessLevel === "confidential" || state.accessLevel === "permissive")
        && typeof state.proofRequired === "boolean"
        && (state.datasetHash === null
            || (typeof state.datasetHash === "string" && state.datasetHash.length <= 256))
        && (state.inspectionHash === null
            || (typeof state.inspectionHash === "string" && state.inspectionHash.length <= 256))
        && (state.sessionId === undefined || typeof state.sessionId === "string");
}

export function parseLivePeerSyncState(raw: string): LivePeerSyncState {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("The connected device sent invalid sync information.");
    }
    if (!isLivePeerSyncState(value)) {
        throw new Error("The connected device sent invalid sync information.");
    }
    return value;
}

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
