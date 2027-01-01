import type * as core from "#src/core";
import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { AccessLevel } from "#lib/syncTypes";

export type PeerSnapshotDependencies = {
    getPayloadRole(): "hub" | "device";
    getEventId(): string;
    getAccessLevel(): AccessLevel | null;
    getDataTier(local: LivePeerSyncState, remote: LivePeerSyncState): AccessLevel | null;
    createPayload(role: "hub" | "device"): Promise<string>;
    createPermissiveSnapshot(snapshot: core.SyncPayload, inspectionHash: string): core.SyncPayload;
};

export function createPeerSnapshotFactory(dependencies: PeerSnapshotDependencies) {
    async function create(
        localState: LivePeerSyncState,
        remoteState: LivePeerSyncState,
        forcePermissive: boolean = false,
    ): Promise<string | null> {
        const dataTier = forcePermissive
            && localState.eventId === remoteState.eventId
            && localState.inspectionHash
            && localState.inspectionHash === remoteState.inspectionHash
            ? "permissive"
            : dependencies.getDataTier(localState, remoteState);
        if (!dataTier) return null;
        if (dependencies.getEventId() !== localState.eventId
            || dependencies.getAccessLevel() !== localState.accessLevel) return null;
        const snapshot = JSON.parse(await dependencies.createPayload(
            dependencies.getPayloadRole(),
        )) as core.SyncPayload;
        if (snapshot.e !== localState.eventId) return null;
        if (dataTier === "confidential"
            && (snapshot.m !== "confidential" || snapshot.h !== localState.datasetHash)) return null;
        if (dataTier === "permissive"
            && snapshot.m === "permissive"
            && snapshot.h !== localState.inspectionHash) return null;
        if (dataTier === "permissive" && snapshot.m === "confidential") {
            if (!localState.inspectionHash) return null;
            return JSON.stringify(dependencies.createPermissiveSnapshot(snapshot, localState.inspectionHash));
        }
        return JSON.stringify(snapshot);
    }

    return { create };
}
