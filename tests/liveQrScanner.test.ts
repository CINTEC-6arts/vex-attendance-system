import { expect, test } from "bun:test";
import { liveSnapshotPrefix } from "#lib/liveSyncMessage";
import { isSupportedSyncPayloadText } from "#src/sync/ui/liveQrScanner";

const supportedPayload = JSON.stringify({
    v: 6,
    m: "confidential",
    e: "event",
    h: "dataset",
    s: "snapshot",
});

test("live QR scanner recognises supported QR snapshot payloads", () => {
    expect(isSupportedSyncPayloadText(supportedPayload)).toBe(true);
    expect(isSupportedSyncPayloadText(liveSnapshotPrefix + supportedPayload)).toBe(true);
});

test("live QR scanner rejects malformed and incomplete snapshot payloads", () => {
    expect(isSupportedSyncPayloadText("not json")).toBe(false);
    expect(isSupportedSyncPayloadText(JSON.stringify({
        v: 6,
        m: "confidential",
        e: "event",
    }))).toBe(false);
});
