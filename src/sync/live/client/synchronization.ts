import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { AccessLevel } from "#lib/syncTypes";
import { liveSnapshotPrefix, liveSyncStatePrefix } from "#lib/liveSyncMessage";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";

export type ClientPeerSynchronizationDependencies = {
    state: ClientLiveSyncState;
    getLocalSyncState(): Promise<LivePeerSyncState>;
    isApplyingSnapshot(): boolean;
    sendAuthChallenge(): Promise<void>;
    peerRequiresProof(local: LivePeerSyncState, remote: LivePeerSyncState): boolean;
    createPeerSnapshot(
        local: LivePeerSyncState,
        remote: LivePeerSyncState,
        forcePermissive: boolean,
    ): Promise<string | null>;
    getEventId(): string;
    getAccessLevel(): AccessLevel | null;
    createAndSendDeferredSnapshot(
        channel: RTCDataChannel,
        local: LivePeerSyncState,
        remote: LivePeerSyncState,
        sequence: number,
    ): Promise<void>;
    addSnapshotMetadata(raw: string, sequence: number): string;
    sendDeviceName(channel: RTCDataChannel): void;
};

export function createClientPeerSynchronizer(dependencies: ClientPeerSynchronizationDependencies) {
    const { state } = dependencies;

    function syncPeer(): Promise<void> {
        const currentSync = state.syncQueue.then(syncPeerOnce);
        state.syncQueue = currentSync.catch(() => {});
        return currentSync;
    }

    async function syncPeerOnce(): Promise<void> {
        const channel = state.channel;
        if (channel?.readyState !== "open") return;
        const remoteState = state.hostSyncState;
        const localState = await dependencies.getLocalSyncState();
        const localStateText = JSON.stringify(localState);
        if (state.syncStateAnnouncement !== localStateText) {
            channel.send(liveSyncStatePrefix + localStateText);
            state.syncStateAnnouncement = localStateText;
        }
        if (!remoteState || dependencies.isApplyingSnapshot()) return;
        await dependencies.sendAuthChallenge();
        const requiresProof = dependencies.peerRequiresProof(localState, remoteState);
        const isAuthenticated = !requiresProof
            || (!localState.proofRequired && !remoteState.proofRequired)
            || state.authenticatedEvent === localState.eventId;
        const snapshot = await dependencies.createPeerSnapshot(
            localState,
            remoteState,
            requiresProof && !isAuthenticated,
        );
        if (snapshot) {
            if (state.channel !== channel
                || dependencies.getEventId() !== localState.eventId
                || dependencies.getAccessLevel() !== localState.accessLevel) return;
            const snapshotTier = (JSON.parse(snapshot) as { m?: string }).m;
            if (requiresProof && state.authenticatedEvent !== localState.eventId
                && snapshotTier !== "permissive") return;
            const sequence = state.sendSequence + 1;
            await dependencies.createAndSendDeferredSnapshot(channel, localState, remoteState, sequence);
            if (state.channel !== channel
                || channel.readyState !== "open"
                || dependencies.getEventId() !== localState.eventId
                || dependencies.getAccessLevel() !== localState.accessLevel
                || state.hostSyncState !== remoteState) return;
            channel.send(liveSnapshotPrefix + dependencies.addSnapshotMetadata(snapshot, sequence));
            state.sendSequence = sequence;
        }
        if (state.sendSequence === 0) dependencies.sendDeviceName(channel);
    }

    return { syncPeer, syncPeerOnce };
}
