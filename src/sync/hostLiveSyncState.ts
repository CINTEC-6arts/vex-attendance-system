import type { LiveAuthMessage } from "#lib/liveSyncAuth";
import type { LivePeerSyncState } from "#lib/liveSyncState";

export type HostKeepAliveState = {
    connectedAt: number;
    lastReceivedAt: number | null;
    probeAttempts: number;
    probeTimer: number | null;
};

export class HostLiveSyncState {
    readonly peers = new Map<string, RTCPeerConnection>();
    readonly channels = new Map<string, RTCDataChannel>();
    readonly keepAliveStates = new Map<string, HostKeepAliveState>();
    lastBroadcastDeviceCount: number | null = null;
    lastResponsiveSessions = new Set<string>();
    readonly peerSyncStates = new Map<string, LivePeerSyncState>();
    readonly peerStateAnnouncements = new Map<string, string>();
    readonly peerDeviceIds = new Map<string, string>();
    readonly peerNamesAnnounced = new Set<string>();
    readonly peerForcedPermissive = new Map<string, boolean>();
    readonly forcedPermissiveAcknowledged = new Set<string>();
    readonly peerAuthenticatedEvents = new Map<string, string>();
    readonly authChallenges = new Map<string, LiveAuthMessage>();
    readonly initialSnapshotPending = new Set<string>();
    readonly sendSequences = new Map<string, number>();
    readonly receiveSequences = new Map<string, number>();
    readonly acknowledgedSequences = new Map<string, number>();
    pendingOfferSession: string | null = null;
    keepAliveTimer: number | null = null;
}
