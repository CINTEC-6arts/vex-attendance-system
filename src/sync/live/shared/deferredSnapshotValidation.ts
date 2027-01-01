import { isLiveSyncMetadata } from "#lib/liveSyncRevision";
import type { ParsedSyncPayload } from "#lib/syncTypes";
import type { DeferredLiveSyncEnvelope } from "#lib/liveSyncDeferred";

export type DeferredSnapshotValidationDependencies = {
    getRecipientDeviceId(): string;
    getRevisionLengths(): {
        attendance: number;
        inspection: number;
        removedStudents: number;
    };
};

export function createDeferredSnapshotValidator(
    dependencies: DeferredSnapshotValidationDependencies,
) {
    return function validateSnapshot(raw: string, envelope: DeferredLiveSyncEnvelope): void {
        const payload = JSON.parse(raw) as ParsedSyncPayload;
        if (payload.v !== 6
            || payload.m !== "confidential"
            || payload.e !== envelope.eventId
            || payload.h !== envelope.datasetHash
            || envelope.recipientDeviceId !== dependencies.getRecipientDeviceId()
            || !payload.d
            || payload.d.id !== envelope.senderDeviceId
            || payload.d.role !== "device"
            || !isLiveSyncMetadata(payload.live, dependencies.getRevisionLengths())
            || payload.live.sequence !== envelope.sequence) {
            throw new Error("The encrypted update metadata does not match its snapshot.");
        }
    };
}
