import { liveSnapshotPrefix } from "#lib/liveSyncMessage";

export type SyncPayloadRouterDependencies = {
    handleLiveSignal(raw: string): Promise<boolean>;
    requireConfidentialAccess(): void;
    receiveLiveSnapshot(raw: string): Promise<void>;
    applySnapshotPayload(
        raw: string,
        liveInitial: boolean,
        live: boolean,
        isCurrent: () => boolean,
    ): Promise<void>;
};

export function createSyncPayloadRouter(dependencies: SyncPayloadRouterDependencies) {
    return async function route(
        raw: string,
        liveInitial: boolean = false,
        live: boolean = false,
        isCurrent: () => boolean = () => true,
    ): Promise<void> {
        if (await dependencies.handleLiveSignal(raw)) return;
        if (raw.startsWith(liveSnapshotPrefix)) {
            dependencies.requireConfidentialAccess();
            await dependencies.receiveLiveSnapshot(raw.slice(liveSnapshotPrefix.length));
            return;
        }
        await dependencies.applySnapshotPayload(raw, liveInitial, live, isCurrent);
    };
}
