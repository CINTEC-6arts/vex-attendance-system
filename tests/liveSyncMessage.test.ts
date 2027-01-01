import { expect, test } from "bun:test";
import {
    liveAckPrefix,
    liveAuthChallengePrefix,
    liveAuthResponsePrefix,
    liveDeferredAckPrefix,
    liveDeferredSnapshotPrefix,
    liveDeferredStatusPrefix,
    liveDeviceCountPrefix,
    liveDeviceNamePrefix,
    liveForcePermissiveMessage,
    liveHeartbeatMessage,
    liveKeepAlivePrefix,
    liveProbeMessage,
    liveResyncRequestMessage,
    liveSyncStatePrefix,
    parseLiveSyncMessage,
} from "#lib/liveSyncMessage";

test("live message parsing distinguishes control messages from keep-alive extensions", () => {
    expect(parseLiveSyncMessage(liveHeartbeatMessage)).toEqual({ type: "heartbeat" });
    expect(parseLiveSyncMessage(`${liveKeepAlivePrefix}pong`)).toEqual({ type: "pong" });
    expect(parseLiveSyncMessage(liveResyncRequestMessage)).toEqual({ type: "resync-request" });
    expect(parseLiveSyncMessage(`${liveAckPrefix}12`)).toEqual({ type: "ack", sequence: "12" });
    expect(parseLiveSyncMessage(`${liveKeepAlivePrefix}future-control`)).toEqual({ type: "keepalive" });
});

test("live message parsing extracts payloads and leaves malformed values for validation", () => {
    expect(parseLiveSyncMessage(`${liveSyncStatePrefix}{}`)).toEqual({
        type: "sync-state",
        message: `${liveSyncStatePrefix}{}`,
    });
    expect(parseLiveSyncMessage("vex-sync:snapshot")).toEqual({
        type: "snapshot",
        payload: "snapshot",
    });
    expect(parseLiveSyncMessage(`${liveAckPrefix}not-a-number`)).toEqual({
        type: "ack",
        sequence: "not-a-number",
    });
    expect(parseLiveSyncMessage("unrecognised")).toEqual({ type: "unknown" });
});

test("live message parsing extracts protocol-specific message data", () => {
    const cases = [
        [`${liveAuthChallengePrefix}{}`, { type: "auth", message: `${liveAuthChallengePrefix}{}` }],
        [`${liveAuthResponsePrefix}{}`, { type: "auth", message: `${liveAuthResponsePrefix}{}` }],
        [liveForcePermissiveMessage, { type: "force-permissive" }],
        [liveProbeMessage, { type: "probe" }],
        [`${liveDeferredSnapshotPrefix}envelope`, { type: "deferred-snapshot", envelope: "envelope" }],
        [`${liveDeferredAckPrefix}ack`, { type: "deferred-ack", payload: "ack" }],
        [`${liveDeferredStatusPrefix}status`, { type: "deferred-status", payload: "status" }],
        [`${liveDeviceNamePrefix} Device `, { type: "device-name", name: " Device " }],
        [`${liveDeviceCountPrefix}3`, { type: "device-count", count: "3" }],
    ] as const;

    for (const [message, expected] of cases) {
        expect(parseLiveSyncMessage(message)).toEqual(expected);
    }
});
