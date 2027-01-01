import { expect, test } from "bun:test";
import {
    createLiveSyncProof,
    deriveLiveSyncProofKey,
    parseLiveAuthMessage,
    verifyLiveSyncProof,
} from "#lib/liveSyncAuth";

test("confidential live-sync proof is bound to the key, event, session, and challenge", async () => {
    const keyBytes = new Uint8Array(32).fill(42);
    const key = await deriveLiveSyncProofKey(keyBytes, "event-a");
    const wrongKey = await deriveLiveSyncProofKey(new Uint8Array(32).fill(17), "event-a");
    const proof = await createLiveSyncProof(key, "event-a", "session-a", "challenge-a");

    expect(await verifyLiveSyncProof(key, "event-a", "session-a", "challenge-a", proof)).toBe(true);
    expect(await verifyLiveSyncProof(wrongKey, "event-a", "session-a", "challenge-a", proof)).toBe(false);
    expect(await verifyLiveSyncProof(key, "event-b", "session-a", "challenge-a", proof)).toBe(false);
    expect(await verifyLiveSyncProof(key, "event-a", "session-b", "challenge-a", proof)).toBe(false);
    expect(await verifyLiveSyncProof(key, "event-a", "session-a", "challenge-b", proof)).toBe(false);
    expect(await verifyLiveSyncProof(key, "event-a", "session-a", "challenge-a", "invalid")).toBe(false);
});

test("live authentication messages enforce bounded identifiers and encoded proof fields", () => {
    const message = {
        eventId: "event-a",
        sessionId: "session-a",
        challenge: "c".repeat(32),
        proof: "p".repeat(43),
    };

    expect(parseLiveAuthMessage(JSON.stringify(message))).toEqual(message);
    expect(() => parseLiveAuthMessage("{")).toThrow("The connected device sent invalid authentication data.");
    expect(() => parseLiveAuthMessage(JSON.stringify({ ...message, eventId: "e".repeat(129) })))
        .toThrow("The connected device sent invalid authentication data.");
    expect(() => parseLiveAuthMessage(JSON.stringify({ ...message, challenge: "short" })))
        .toThrow("The connected device sent invalid authentication data.");
    expect(() => parseLiveAuthMessage(JSON.stringify({ ...message, proof: "invalid" })))
        .toThrow("The connected device sent invalid authentication data.");
});
