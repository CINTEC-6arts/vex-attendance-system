import { expect, test } from "bun:test";
import {
    createLiveSyncProof,
    deriveLiveSyncProofKey,
    verifyLiveSyncProof,
} from "./liveSyncAuth";

test("live-sync confidential proof requires the matching key, event and session", async () => {
    const keyBytes = new Uint8Array(32).fill(42);
    const key = await deriveLiveSyncProofKey(keyBytes, "event");
    const wrongKey = await deriveLiveSyncProofKey(new Uint8Array(32).fill(17), "event");
    const proof = await createLiveSyncProof(key, "event", "session", "challenge");

    expect(await verifyLiveSyncProof(key, "event", "session", "challenge", proof)).toBe(true);
    expect(await verifyLiveSyncProof(wrongKey, "event", "session", "challenge", proof)).toBe(false);
    expect(await verifyLiveSyncProof(key, "event", "other-session", "challenge", proof)).toBe(false);
    expect(await verifyLiveSyncProof(key, "other-event", "session", "challenge", proof)).toBe(false);
    expect(await verifyLiveSyncProof(key, "event", "session", "challenge", "invalid")).toBe(false);
});
