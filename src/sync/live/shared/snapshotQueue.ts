import type { LivePeerSyncState } from "#lib/liveSyncState";

export type LiveSnapshotQueueDependencies = {
    receiveSnapshot(
        raw: string,
        remoteState: LivePeerSyncState | undefined,
        hostSession: string | undefined,
        isCurrent: () => boolean,
        channel: RTCDataChannel | undefined,
    ): Promise<void>;
    showError(error: unknown): void;
};

export function createLiveSnapshotQueue(dependencies: LiveSnapshotQueueDependencies) {
    let queue: Promise<void> = Promise.resolve();

    function run(task: () => Promise<void>): Promise<void> {
        const nextTask = queue.then(task);
        queue = nextTask.catch(() => {});
        return nextTask;
    }

    function queueSnapshot(
        raw: string,
        remoteState: LivePeerSyncState | undefined,
        isCurrent: () => boolean,
        hostSession?: string,
        channel?: RTCDataChannel,
    ): void {
        void run(async () => {
            if (!isCurrent()) return;
            await dependencies.receiveSnapshot(raw, remoteState, hostSession, isCurrent, channel);
        }).catch((syncError) => {
            if (isCurrent()) dependencies.showError(syncError);
        });
    }

    return {
        run,
        queueSnapshot,
    };
}
