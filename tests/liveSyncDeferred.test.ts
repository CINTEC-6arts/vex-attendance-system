import { expect, test } from "bun:test";
import {
    createDeferredLiveSyncEnvelopeId,
    decryptDeferredLiveSyncSnapshot,
    deriveDeferredLiveSyncKey,
    encryptDeferredLiveSyncSnapshot,
} from "#lib/liveSyncDeferred";

const metadata = {
    v: 1 as const,
    id: createDeferredLiveSyncEnvelopeId("event-1", "client-1", "host-1", "session-1"),
    eventId: "event-1",
    datasetHash: "a".repeat(64),
    senderDeviceId: "client-1",
    recipientDeviceId: "host-1",
    hostSessionId: "session-1",
    sequence: 1,
};

test("deferred confidential snapshots encrypt and decrypt with the event key", async () => {
    const keyBytes = new Uint8Array(32).fill(7);
    const key = await deriveDeferredLiveSyncKey(keyBytes, metadata.eventId);
    const envelope = await encryptDeferredLiveSyncSnapshot(
        JSON.stringify({ m: "confidential", s: "restricted" }),
        key,
        metadata,
    );

    expect(envelope.ciphertext).not.toContain("restricted");
    expect(await decryptDeferredLiveSyncSnapshot(envelope, key))
        .toBe(JSON.stringify({ m: "confidential", s: "restricted" }));
});

test("deferred snapshots reject a different event key or modified metadata", async () => {
    const keyBytes = new Uint8Array(32).fill(9);
    const key = await deriveDeferredLiveSyncKey(keyBytes, metadata.eventId);
    const envelope = await encryptDeferredLiveSyncSnapshot("secret", key, metadata);
    const otherEventKey = await deriveDeferredLiveSyncKey(keyBytes, "event-2");

    await expect(decryptDeferredLiveSyncSnapshot(envelope, otherEventKey)).rejects.toThrow();
    await expect(decryptDeferredLiveSyncSnapshot(
        { ...envelope, senderDeviceId: "another-device" },
        key,
    )).rejects.toThrow();
});
