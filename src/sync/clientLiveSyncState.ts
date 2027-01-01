import type { LiveAuthMessage } from "#lib/liveSyncAuth";
import type { LivePeerSyncState } from "#lib/liveSyncState";

export class ClientLiveSyncState {
    peer: RTCPeerConnection | null = null;
    channel: RTCDataChannel | null = null;
    hostSyncState: LivePeerSyncState | null = null;
    hostDeviceName: string | null = null;
    deviceCount = 0;
    hostIdentityAnnounced = false;
    deviceNameSent = false;
    syncStateAnnouncement = "";
    syncQueue: Promise<void> = Promise.resolve();
    readonly deferredHostCounts = new Map<string, number>();
    authenticatedEvent: string | null = null;
    authChallenge: LiveAuthMessage | null = null;
    sendSequence = 0;
    receiveSequence = 0;
    acknowledgedSequence = 0;
    initialSnapshotPending = false;
    awaitingConflictResolution = false;
    heartbeatTimer: number | null = null;

    constructor(public hostDeviceId: string | null) {}
}
