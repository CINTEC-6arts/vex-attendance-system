import {
    countDeferredLiveSyncSnapshots,
    createDeferredLiveSyncEnvelopeId,
    encryptDeferredLiveSyncSnapshot,
    isDeferredLiveSyncEnvelope,
    listDeferredLiveSyncSnapshots,
    saveDeferredLiveSyncSnapshot,
    deleteDeferredLiveSyncSnapshot,
} from "#lib/liveSyncDeferred";
import {
    liveDeferredAckPrefix,
    liveDeferredSnapshotPrefix,
} from "#lib/liveSyncMessage";
import type { LivePeerSyncState } from "#lib/liveSyncState";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { HostLiveSyncState } from "#src/sync/live/host/state";
import type { DeferredLiveSyncEnvelope } from "#lib/liveSyncDeferred";
import type { AccessLevel } from "#lib/syncTypes";

export type DeferredSyncLocalState = {
    eventId: string | null;
    accessLevel: AccessLevel | null;
    deviceId: string;
    key: CryptoKey | null;
};

export type DeferredSyncDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    getLocalState(): DeferredSyncLocalState;
    getEventIds(): string[];
    getPayloadRole(): "hub" | "device";
    createPayload(role: "hub" | "device"): Promise<string>;
    addSnapshotMetadata(raw: string, sequence: number): string;
    refreshStatus(eventId?: string): Promise<void>;
    broadcastQueueStatus(eventId: string, pendingCount: number): void;
    reconcile(eventId: string): Promise<void>;
    showError(message: string): void;
};

export function createDeferredSync(dependencies: DeferredSyncDependencies) {
    const failedSnapshotIds = new Set<string>();
    const missingKeyWarningEvents = new Set<string>();
    const { hostState, clientState } = dependencies;

    async function createAndSendSnapshot(
        channel: RTCDataChannel,
        localState: LivePeerSyncState,
        remoteState: LivePeerSyncState,
        sequence: number,
    ): Promise<void> {
        if (localState.accessLevel !== "confidential"
            || remoteState.accessLevel !== "permissive"
            || !localState.eventId
            || localState.eventId !== remoteState.eventId
            || !localState.datasetHash
            || !localState.inspectionHash
            || localState.inspectionHash !== remoteState.inspectionHash
            || !remoteState.sessionId) return;
        const local = dependencies.getLocalState();
        const key = local.key;
        if (!key) {
            if (!missingKeyWarningEvents.has(localState.eventId)) {
                missingKeyWarningEvents.add(localState.eventId);
                dependencies.showError(
                    "Confidential changes cannot be queued safely because this event has no encrypted confidential key.",
                );
            }
            return;
        }
        const snapshot = await dependencies.createPayload(dependencies.getPayloadRole());
        const parsed = JSON.parse(snapshot) as { m?: string; h?: string };
        if (parsed.m !== "confidential" || parsed.h !== localState.datasetHash) return;
        const metadata = {
            v: 1 as const,
            id: createDeferredLiveSyncEnvelopeId(
                localState.eventId,
                localState.deviceId,
                remoteState.deviceId,
                remoteState.sessionId,
            ),
            eventId: localState.eventId,
            datasetHash: localState.datasetHash,
            senderDeviceId: localState.deviceId,
            recipientDeviceId: remoteState.deviceId,
            hostSessionId: remoteState.sessionId,
            sequence,
        };
        const envelope = await encryptDeferredLiveSyncSnapshot(
            dependencies.addSnapshotMetadata(snapshot, sequence),
            key,
            metadata,
        );
        await saveDeferredLiveSyncSnapshot("outbox", envelope);
        const current = dependencies.getLocalState();
        if (channel !== clientState.channel
            || channel.readyState !== "open"
            || current.eventId !== localState.eventId
            || current.accessLevel !== "confidential"
            || current.key !== key
            || clientState.hostSyncState !== remoteState) return;
        channel.send(liveDeferredSnapshotPrefix + JSON.stringify(envelope));
        await dependencies.refreshStatus(localState.eventId);
    }

    async function resendSnapshots(channel: RTCDataChannel): Promise<void> {
        const remoteState = clientState.hostSyncState;
        if (!remoteState || channel !== clientState.channel || channel.readyState !== "open") return;
        const local = dependencies.getLocalState();
        const eventIds = new Set(dependencies.getEventIds());
        if (local.eventId) eventIds.add(local.eventId);
        for (const eventId of eventIds) {
            const envelopes = await listDeferredLiveSyncSnapshots(
                "outbox",
                eventId,
                remoteState.deviceId,
            );
            for (const envelope of envelopes) {
                if (channel !== clientState.channel || channel.readyState !== "open") return;
                channel.send(liveDeferredSnapshotPrefix + JSON.stringify(envelope));
            }
        }
        await dependencies.refreshStatus();
    }

    async function handleReceivedSnapshot(
        session: string,
        channel: RTCDataChannel,
        raw: string,
    ): Promise<void> {
        let value: unknown;
        try {
            value = JSON.parse(raw);
        } catch {
            throw new Error("The connected device sent an invalid deferred update.");
        }
        if (!isDeferredLiveSyncEnvelope(value)) {
            throw new Error("The connected device sent an invalid deferred update.");
        }
        const envelope: DeferredLiveSyncEnvelope = value;
        const remoteState = hostState.peerSyncStates.get(session);
        const local = dependencies.getLocalState();
        if (!remoteState
            || channel !== hostState.channels.get(session)
            || channel.readyState !== "open"
            || remoteState.deviceId !== envelope.senderDeviceId
            || remoteState.datasetHash !== envelope.datasetHash
            || envelope.recipientDeviceId !== local.deviceId
            || !dependencies.getEventIds().includes(envelope.eventId)) {
            throw new Error("The deferred update does not match this connected device or event.");
        }
        const existing = (await listDeferredLiveSyncSnapshots("inbox", envelope.eventId))
            .find((storedEnvelope) => storedEnvelope.id === envelope.id);
        if (!existing || envelope.sequence > existing.sequence) failedSnapshotIds.delete(envelope.id);
        await saveDeferredLiveSyncSnapshot("inbox", envelope);
        const pendingCount = await countDeferredLiveSyncSnapshots("inbox", envelope.eventId);
        channel.send(liveDeferredAckPrefix + JSON.stringify({
            id: envelope.id,
            eventId: envelope.eventId,
            pendingCount,
        }));
        dependencies.broadcastQueueStatus(envelope.eventId, pendingCount);
        const current = dependencies.getLocalState();
        if (current.eventId === envelope.eventId
            && current.accessLevel === "confidential"
            && current.key) {
            await dependencies.reconcile(envelope.eventId);
        } else if (current.eventId === envelope.eventId) {
            await dependencies.refreshStatus(envelope.eventId);
        }
    }

    async function handleAcknowledgement(raw: string): Promise<void> {
        let value: unknown;
        try {
            value = JSON.parse(raw);
        } catch {
            throw new Error("The live-sync host sent an invalid deferred-update acknowledgement.");
        }
        if (!value || typeof value !== "object") {
            throw new Error("The live-sync host sent an invalid deferred-update acknowledgement.");
        }
        const acknowledgement = value as { id?: unknown; eventId?: unknown; pendingCount?: unknown };
        if (typeof acknowledgement.id !== "string"
            || typeof acknowledgement.eventId !== "string"
            || !Number.isSafeInteger(acknowledgement.pendingCount)
            || (acknowledgement.pendingCount as number) < 0
            || (acknowledgement.pendingCount as number) > 256) {
            throw new Error("The live-sync host sent an invalid deferred-update acknowledgement.");
        }
        const remoteState = clientState.hostSyncState;
        if (!remoteState || acknowledgement.eventId !== remoteState.eventId) return;
        const pendingEnvelopes = await listDeferredLiveSyncSnapshots(
            "outbox",
            acknowledgement.eventId,
            remoteState.deviceId,
        );
        if (!pendingEnvelopes.some((envelope) => envelope.id === acknowledgement.id)) return;
        await deleteDeferredLiveSyncSnapshot("outbox", acknowledgement.id);
        await dependencies.refreshStatus(acknowledgement.eventId);
    }

    async function handleQueueStatus(raw: string): Promise<void> {
        let value: unknown;
        try {
            value = JSON.parse(raw);
        } catch {
            throw new Error("The live-sync host sent an invalid deferred-update status.");
        }
        if (!value || typeof value !== "object") {
            throw new Error("The live-sync host sent an invalid deferred-update status.");
        }
        const status = value as { eventId?: unknown; pendingCount?: unknown };
        if (typeof status.eventId !== "string"
            || !Number.isSafeInteger(status.pendingCount)
            || (status.pendingCount as number) < 0
            || (status.pendingCount as number) > 256) {
            throw new Error("The live-sync host sent an invalid deferred-update status.");
        }
        if (clientState.hostSyncState?.eventId !== status.eventId) return;
        clientState.deferredHostCounts.set(status.eventId, status.pendingCount as number);
        await dependencies.refreshStatus(status.eventId);
    }

    return {
        failedSnapshotIds,
        createAndSendSnapshot,
        resendSnapshots,
        handleReceivedSnapshot,
        handleAcknowledgement,
        handleQueueStatus,
    };
}
