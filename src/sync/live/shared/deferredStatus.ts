import { liveDeferredStatusPrefix } from "#lib/liveSyncMessage";
import { LiveSyncRole, type LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { HostLiveSyncState } from "#src/sync/live/host/state";

export type DeferredStatusDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    getRole(): LiveSyncRoleType | null;
    getEventId(): string;
    countSnapshots(direction: "inbox" | "outbox", eventId: string): Promise<number>;
    setStatus(message: string): void;
};

export function createDeferredStatus(dependencies: DeferredStatusDependencies) {
    async function refresh(eventId: string = dependencies.getEventId()): Promise<void> {
        if (!eventId) {
            dependencies.setStatus("");
            return;
        }
        if (dependencies.getRole() === LiveSyncRole.HOST) {
            const count = await dependencies.countSnapshots("inbox", eventId);
            dependencies.setStatus(count
                ? `${count} encrypted confidential update${count === 1 ? "" : "s"} waiting to be reconciled.`
                : "");
            return;
        }
        if (dependencies.getRole() === LiveSyncRole.CLIENT) {
            const outboxCount = await dependencies.countSnapshots("outbox", eventId);
            if (outboxCount) {
                dependencies.setStatus(
                    `${outboxCount} encrypted confidential update${outboxCount === 1 ? "" : "s"} waiting to reach the host.`,
                );
                return;
            }
            const hostCount = dependencies.clientState.deferredHostCounts.get(eventId) || 0;
            dependencies.setStatus(hostCount
                ? `The host is holding ${hostCount} encrypted confidential update${hostCount === 1 ? "" : "s"} for reconciliation.`
                : "");
            return;
        }
        dependencies.setStatus("");
    }

    function broadcast(eventId: string, pendingCount: number): void {
        if (dependencies.getRole() !== LiveSyncRole.HOST) return;
        const message = liveDeferredStatusPrefix + JSON.stringify({ eventId, pendingCount });
        dependencies.hostState.channels.forEach((channel, session) => {
            if (channel.readyState !== "open"
                || dependencies.hostState.peerSyncStates.get(session)?.eventId !== eventId) return;
            channel.send(message);
        });
    }

    return {
        refresh,
        broadcast,
    };
}
