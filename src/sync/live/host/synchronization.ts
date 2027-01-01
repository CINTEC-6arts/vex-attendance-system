import type { LiveAuthMessage } from "#lib/liveSyncAuth";
import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { AccessLevel } from "#lib/syncTypes";
import {
    liveAuthChallengePrefix,
    liveSnapshotPrefix,
    liveSyncStatePrefix,
} from "#lib/liveSyncMessage";
import type { HostLiveSyncState } from "#src/sync/live/host/state";

export type HostPeerSynchronizationDependencies = {
    state: HostLiveSyncState;
    getLocalSyncState(): Promise<LivePeerSyncState>;
    isApplyingSnapshot(): boolean;
    peerRequiresProof(local: LivePeerSyncState, remote: LivePeerSyncState): boolean;
    createChallenge(eventId: string, sessionId: string): LiveAuthMessage;
    createPeerSnapshot(
        local: LivePeerSyncState,
        remote: LivePeerSyncState,
        forcePermissive: boolean,
    ): Promise<string | null>;
    getEventId(): string;
    getAccessLevel(): AccessLevel | null;
    addSnapshotMetadata(raw: string, sequence: number): string;
};

export function createHostPeerSynchronizer(dependencies: HostPeerSynchronizationDependencies) {
    const { state } = dependencies;

    async function syncPeer(session: string): Promise<void> {
        const channel = state.channels.get(session);
        if (!channel || channel.readyState !== "open") return;
        const localState = await dependencies.getLocalSyncState();
        const localStateText = JSON.stringify({ ...localState, sessionId: session });
        if (state.peerStateAnnouncements.get(session) !== localStateText) {
            channel.send(liveSyncStatePrefix + localStateText);
            state.peerStateAnnouncements.set(session, localStateText);
        }
        const remoteState = state.peerSyncStates.get(session);
        if (!remoteState || dependencies.isApplyingSnapshot()) return;
        const requiresProof = dependencies.peerRequiresProof(localState, remoteState);
        if (requiresProof && localState.proofRequired && remoteState.proofRequired) {
            if (state.peerAuthenticatedEvents.get(session) !== localState.eventId) {
                const existing = state.authChallenges.get(session);
                const challenge = existing?.eventId === localState.eventId
                    ? existing
                    : dependencies.createChallenge(localState.eventId!, session);
                state.authChallenges.set(session, challenge);
                channel.send(liveAuthChallengePrefix + JSON.stringify(challenge));
            }
        }
        const isAuthenticated = !requiresProof
            || (!localState.proofRequired && !remoteState.proofRequired)
            || state.peerAuthenticatedEvents.get(session) === localState.eventId;
        const snapshot = await dependencies.createPeerSnapshot(
            localState,
            remoteState,
            state.peerForcedPermissive.get(session) === true || (requiresProof && !isAuthenticated),
        );
        if (snapshot) {
            if (state.channels.get(session) !== channel
                || dependencies.getEventId() !== localState.eventId
                || dependencies.getAccessLevel() !== localState.accessLevel) return;
            const snapshotTier = (JSON.parse(snapshot) as { m?: string }).m;
            if ((state.peerForcedPermissive.get(session) === true
                || (requiresProof && state.peerAuthenticatedEvents.get(session) !== localState.eventId))
                && snapshotTier !== "permissive") return;
            const sequence = (state.sendSequences.get(session) || 0) + 1;
            channel.send(liveSnapshotPrefix + dependencies.addSnapshotMetadata(snapshot, sequence));
            state.sendSequences.set(session, sequence);
        }
    }

    return { syncPeer };
}
