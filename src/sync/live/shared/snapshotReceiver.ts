import type * as core from "#src/core";
import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { AccessLevel } from "#lib/syncTypes";
import { isLiveSyncMetadata } from "#lib/liveSyncRevision";
import { liveAckPrefix, liveResyncRequestMessage } from "#lib/liveSyncMessage";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { HostLiveSyncState } from "#src/sync/live/host/state";
import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";

export type SnapshotReceiverDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    getRole(): LiveSyncRole | null;
    getEventId(): string;
    getLocalSyncState(): Promise<LivePeerSyncState>;
    getRevisionLengths(accessLevel: AccessLevel): {
        attendance: number;
        inspection: number;
        removedStudents: number;
    };
    getDataTier(local: LivePeerSyncState, remote: LivePeerSyncState): AccessLevel | null;
    peerRequiresProof(local: LivePeerSyncState, remote: LivePeerSyncState): boolean;
    setApplyingSnapshot(applying: boolean): void;
    applySyncPayload(
        raw: string,
        initialSnapshot: boolean,
        live: boolean,
        isCurrent: () => boolean,
    ): Promise<void>;
    applyConfidentialSnapshot(
        raw: string,
        showChanges: boolean,
        initialGuest: boolean,
        isCurrent: () => boolean,
    ): Promise<void>;
    syncHostPeers(): Promise<void>;
};

export function createLiveSnapshotReceiver(dependencies: SnapshotReceiverDependencies) {
    const { hostState, clientState } = dependencies;

    async function receive(
        raw: string,
        remoteState?: LivePeerSyncState,
        hostSession?: string,
        isCurrent: () => boolean = () => true,
        channel?: RTCDataChannel,
    ): Promise<void> {
        if (!isCurrent()) return;
        dependencies.setApplyingSnapshot(true);
        let snapshotHandled = false;
        let receivedSequence: number | null = null;
        const initialSnapshot = hostSession
            ? hostState.initialSnapshotPending.has(hostSession)
            : clientState.initialSnapshotPending;
        try {
            const payload = JSON.parse(raw) as core.ParsedSyncPayload;
            const peerState = remoteState || clientState.hostSyncState;
            if (!peerState || !payload.e || payload.e !== dependencies.getEventId()) return;
            if ((payload.m !== "permissive" && payload.m !== "confidential")) {
                throw new Error("The connected device sent invalid live-sync revisions.");
            }
            const metadata = payload.live;
            if (!isLiveSyncMetadata(metadata, dependencies.getRevisionLengths(payload.m))) {
                throw new Error("The connected device sent invalid live-sync revisions.");
            }
            const sequence = metadata.sequence;
            receivedSequence = sequence;
            const lastSequence = hostSession
                ? hostState.receiveSequences.get(hostSession) || 0
                : clientState.receiveSequence;
            if (sequence <= lastSequence) {
                if (channel?.readyState === "open") channel.send(liveAckPrefix + sequence);
                return;
            }
            if (sequence > lastSequence + 1 && channel?.readyState === "open") {
                channel.send(liveResyncRequestMessage);
            }
            const localState = await dependencies.getLocalSyncState();
            if (!isCurrent()) return;
            if (payload.m === "confidential" && hostSession) {
                if (hostState.peerForcedPermissive.get(hostSession)) return;
                if (dependencies.peerRequiresProof(localState, peerState)
                    && hostState.peerAuthenticatedEvents.get(hostSession) !== localState.eventId) return;
            }
            const dataTier = dependencies.getDataTier(localState, peerState);
            const validPermissiveFallback = payload.m === "permissive"
                && localState.inspectionHash
                && localState.inspectionHash === peerState.inspectionHash;
            if (!dataTier || (payload.m !== dataTier && !validPermissiveFallback)) return;
            if (payload.m === "permissive"
                || (initialSnapshot && dependencies.getRole() === LiveSyncRole.HOST)) {
                await dependencies.applySyncPayload(raw, initialSnapshot, true, isCurrent);
            } else {
                await dependencies.applyConfidentialSnapshot(
                    raw,
                    true,
                    initialSnapshot && dependencies.getRole() === LiveSyncRole.CLIENT,
                    isCurrent,
                );
            }
            if (!isCurrent()) return;
            snapshotHandled = true;
            if (channel?.readyState === "open") channel.send(liveAckPrefix + sequence);
        } finally {
            dependencies.setApplyingSnapshot(false);
            if (snapshotHandled) {
                if (hostSession) {
                    hostState.initialSnapshotPending.delete(hostSession);
                    if (receivedSequence !== null) hostState.receiveSequences.set(hostSession, receivedSequence);
                } else {
                    clientState.initialSnapshotPending = false;
                    if (receivedSequence !== null) clientState.receiveSequence = receivedSequence;
                }
            }
        }
        if (dependencies.getRole() === LiveSyncRole.HOST) await dependencies.syncHostPeers();
    }

    return { receive };
}
