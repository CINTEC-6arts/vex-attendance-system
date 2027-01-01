import {
    countDeferredLiveSyncSnapshots,
    decryptDeferredLiveSyncSnapshot,
    deleteDeferredLiveSyncSnapshot,
    listDeferredLiveSyncSnapshots,
} from "#lib/liveSyncDeferred";
import type { DeferredLiveSyncEnvelope } from "#lib/liveSyncDeferred";

export type DeferredReconciliationDependencies = {
    failedSnapshotIds: Set<string>;
    getKey(): CryptoKey | null;
    isCurrent(eventId: string, key: CryptoKey): boolean;
    shouldBroadcast(eventId: string): boolean;
    getCurrentEventId(): string | null;
    validateSnapshot(raw: string, envelope: DeferredLiveSyncEnvelope): void;
    applySnapshot(raw: string, isCurrent: () => boolean): Promise<void>;
    setApplyingSnapshot(applying: boolean): void;
    refreshStatus(eventId: string): Promise<void>;
    broadcastQueueStatus(eventId: string, pendingCount: number): void;
    broadcastSnapshot(): Promise<void>;
    showError(message: string): void;
};

export function createDeferredReconciliation(dependencies: DeferredReconciliationDependencies) {
    async function reconcile(eventId: string): Promise<void> {
        const key = dependencies.getKey();
        if (!key || !dependencies.isCurrent(eventId, key)) return;
        const envelopes = await listDeferredLiveSyncSnapshots("inbox", eventId);
        let appliedCount = 0;
        dependencies.setApplyingSnapshot(true);
        try {
            for (const envelope of envelopes) {
                if (!dependencies.isCurrent(eventId, key)) return;
                if (dependencies.failedSnapshotIds.has(envelope.id)) continue;
                try {
                    const raw = await decryptDeferredLiveSyncSnapshot(envelope, key);
                    if (!dependencies.isCurrent(eventId, key)) return;
                    dependencies.validateSnapshot(raw, envelope);
                    await dependencies.applySnapshot(
                        raw,
                        () => dependencies.isCurrent(eventId, key),
                    );
                    if (!dependencies.isCurrent(eventId, key)) return;
                    await deleteDeferredLiveSyncSnapshot("inbox", envelope.id);
                    dependencies.failedSnapshotIds.delete(envelope.id);
                    appliedCount += 1;
                } catch (syncError) {
                    dependencies.failedSnapshotIds.add(envelope.id);
                    dependencies.showError(
                        `A queued confidential update could not be reconciled and remains encrypted: ${syncError instanceof Error ? syncError.message : String(syncError)
                        }`,
                    );
                }
            }
        } finally {
            dependencies.setApplyingSnapshot(false);
        }
        const pendingCount = await countDeferredLiveSyncSnapshots("inbox", eventId);
        if (dependencies.getCurrentEventId() === eventId) {
            await dependencies.refreshStatus(eventId);
            dependencies.broadcastQueueStatus(eventId, pendingCount);
        }
        if (appliedCount && dependencies.shouldBroadcast(eventId)) {
            await dependencies.broadcastSnapshot();
        }
    }

    return { reconcile };
}
