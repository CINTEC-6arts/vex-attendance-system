import { expect, test } from "bun:test";
import {
    createDiscoveryCommitMessage,
    formatPairingCode,
    parseDiscoveryCommit,
    parsePairingCode,
    parseServerMediatedMessage,
    serverInviteLifetimeMs,
} from "#lib/serverMediatedProtocol";

const sha = "ab1234567890abcdef1234567890abcdef123456";

test("pairing codes are normalised while preserving the public locator and private secret", () => {
    const code = formatPairingCode(sha, "A1B2C3");

    expect(code).toBe("ABA1B2C3");
    expect(parsePairingCode("ab-a1 b2c3")).toEqual({
        locator: "AB",
        secret: "A1B2C3",
        normalized: "ABA1B2C3",
    });
    expect(() => parsePairingCode("AB123")).toThrow("Enter the eight-character server pairing code.");
});

test("discovery records accept only unexpired tunnel records within the invite lifetime", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const createdAt = new Date(now - 60_000);
    const expiresAt = new Date(now + serverInviteLifetimeMs - 60_000);
    const message = createDiscoveryCommitMessage(
        "https://sample.trycloudflare.com",
        createdAt,
        expiresAt,
    );

    expect(parseDiscoveryCommit(sha, message, now)).toEqual({
        sha,
        tunnelUrl: "https://sample.trycloudflare.com",
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
    });
    expect(parseDiscoveryCommit(sha, message, expiresAt.getTime())).toBeNull();
    expect(() => createDiscoveryCommitMessage(
        "https://example.com",
        createdAt,
        expiresAt,
    )).toThrow("The server discovery record contains an invalid tunnel URL.");
});

test("server signalling messages enforce their protocol version and payload shape", () => {
    expect(parseServerMediatedMessage(JSON.stringify({
        v: 1,
        type: "offer",
        signal: "encoded-offer",
    }))).toEqual({ v: 1, type: "offer", signal: "encoded-offer" });
    expect(() => parseServerMediatedMessage(JSON.stringify({
        v: 2,
        type: "offer",
        signal: "encoded-offer",
    }))).toThrow("The signalling server sent an invalid message.");
    expect(() => parseServerMediatedMessage(JSON.stringify({
        v: 1,
        type: "offer",
        signal: "",
    }))).toThrow("The signalling server sent an invalid message.");
});
