export const liveSnapshotPrefix = "vex-sync:";
export const liveSyncStatePrefix = "vex-state:";
export const liveDeviceNamePrefix = "vex-name:";
export const liveKeepAlivePrefix = "vex-live:";
export const liveAuthChallengePrefix = "vex-auth-challenge:";
export const liveAuthResponsePrefix = "vex-auth-response:";
export const liveForcePermissiveMessage = "vex-access:force-permissive";
export const liveHeartbeatMessage = `${liveKeepAlivePrefix}heartbeat`;
export const liveProbeMessage = `${liveKeepAlivePrefix}probe`;
export const livePongMessage = `${liveKeepAlivePrefix}pong`;
export const liveResyncRequestMessage = `${liveKeepAlivePrefix}resync`;
export const liveAckPrefix = `${liveKeepAlivePrefix}ack:`;
export const liveDeviceCountPrefix = "vex-devices:";
export const liveDeferredSnapshotPrefix = "vex-deferred:";
export const liveDeferredAckPrefix = "vex-deferred-ack:";
export const liveDeferredStatusPrefix = "vex-deferred-status:";

export type LiveSyncMessage =
    | { type: "auth"; message: string }
    | { type: "resync-request" }
    | { type: "ack"; sequence: string }
    | { type: "device-name"; name: string }
    | { type: "sync-state"; message: string }
    | { type: "heartbeat" | "pong" | "probe" | "keepalive" }
    | { type: "force-permissive" }
    | { type: "deferred-snapshot"; envelope: string }
    | { type: "deferred-ack"; payload: string }
    | { type: "deferred-status"; payload: string }
    | { type: "device-count"; count: string }
    | { type: "snapshot"; payload: string }
    | { type: "unknown" };

export function parseLiveSyncMessage(message: string): LiveSyncMessage {
    if (message.startsWith(liveAuthChallengePrefix) || message.startsWith(liveAuthResponsePrefix)) {
        return { type: "auth", message };
    }
    if (message === liveResyncRequestMessage) return { type: "resync-request" };
    if (message.startsWith(liveAckPrefix)) {
        return { type: "ack", sequence: message.slice(liveAckPrefix.length) };
    }
    if (message.startsWith(liveDeviceNamePrefix)) {
        return { type: "device-name", name: message.slice(liveDeviceNamePrefix.length) };
    }
    if (message.startsWith(liveSyncStatePrefix)) return { type: "sync-state", message };
    if (message === liveHeartbeatMessage) return { type: "heartbeat" };
    if (message === livePongMessage) return { type: "pong" };
    if (message === liveProbeMessage) return { type: "probe" };
    if (message.startsWith(liveKeepAlivePrefix)) return { type: "keepalive" };
    if (message === liveForcePermissiveMessage) return { type: "force-permissive" };
    if (message.startsWith(liveDeferredSnapshotPrefix)) {
        return { type: "deferred-snapshot", envelope: message.slice(liveDeferredSnapshotPrefix.length) };
    }
    if (message.startsWith(liveDeferredAckPrefix)) {
        return { type: "deferred-ack", payload: message.slice(liveDeferredAckPrefix.length) };
    }
    if (message.startsWith(liveDeferredStatusPrefix)) {
        return { type: "deferred-status", payload: message.slice(liveDeferredStatusPrefix.length) };
    }
    if (message.startsWith(liveDeviceCountPrefix)) {
        return { type: "device-count", count: message.slice(liveDeviceCountPrefix.length) };
    }
    if (message.startsWith(liveSnapshotPrefix)) {
        return { type: "snapshot", payload: message.slice(liveSnapshotPrefix.length) };
    }
    return { type: "unknown" };
}
