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
    const code = formatPairingCode(sha, "A1B2C");

    expect(code).toMatch(/^[A-Z0-9~!@#$%^&*=+<>?\-]{6}$/);
    expect(parsePairingCode(`${code.slice(0, 3).toLowerCase()} ${code.slice(3)}`)).toEqual({
        locator: "AB",
        secret: "A1B2C",
        normalized: code,
    });
    expect(() => parsePairingCode("??????")).toThrow("Enter the six-character server pairing code.");
    expect(() => parsePairingCode("AB123")).toThrow("Enter the six-character server pairing code.");
});

test("pairing-code hyphens are retained while group spacing is ignored", () => {
    const codeWithHyphen = Array.from({ length: 256 }, (_, locator) => {
        const hashPrefix = locator.toString(16).padStart(2, "0");
        return formatPairingCode(`${hashPrefix}${sha.slice(2)}`, "A1B2C");
    }).find((code) => code.includes("-"));

    if (!codeWithHyphen) throw new Error("No test code contained a hyphen.");
    expect(parsePairingCode(codeWithHyphen)).toMatchObject({
        normalized: codeWithHyphen,
        secret: "A1B2C",
    });
});

test("the 8-bit locator is diffused across all six pairing-code characters", () => {
    const codes = Array.from({ length: 256 }, (_, locator) => {
        const hashPrefix = locator.toString(16).padStart(2, "0");
        const code = formatPairingCode(`${hashPrefix}${sha.slice(2)}`, "A1B2C");
        expect(parsePairingCode(code)).toMatchObject({
            locator: hashPrefix.toUpperCase(),
            secret: "A1B2C",
        });
        return code;
    });

    for (let position = 0; position < 6; position += 1) {
        expect(new Set(codes.map((code) => code[position])).size).toBeGreaterThan(40);
    }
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
