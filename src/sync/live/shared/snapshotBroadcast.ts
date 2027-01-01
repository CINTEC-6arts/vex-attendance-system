import { LiveSyncRole, type LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";
import type { HostLiveSyncState } from "#src/sync/live/host/state";

export type LiveSnapshotBroadcastDependencies = {
    hostState: HostLiveSyncState;
    getRole(): LiveSyncRoleType | null;
    isApplyingSnapshot(): boolean;
    syncHostPeer(session: string): Promise<void>;
    syncClientPeer(): Promise<void>;
};

export function createLiveSnapshotBroadcaster(dependencies: LiveSnapshotBroadcastDependencies) {
    async function broadcast(): Promise<void> {
        const role = dependencies.getRole();
        if (dependencies.isApplyingSnapshot() || role === null) return;
        if (role === LiveSyncRole.HOST) {
            await Promise.all([...dependencies.hostState.channels.keys()]
                .map((session) => dependencies.syncHostPeer(session)));
        } else {
            await dependencies.syncClientPeer();
        }
    }

    return { broadcast };
}
