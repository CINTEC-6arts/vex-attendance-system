import { expect, test } from "bun:test";
import {
    createDiscoveryCommitMessage,
    formatPairingCode,
    generateInviteSecret,
    pairingCodeAlphabet,
    parseDiscoveryCommit,
    parseHostToServerMessage,
    parsePairingCode,
    parseServerMediatedMessage,
    serverInviteLifetimeMs,
    serverInviteSecretLength,
    serverSignalProtocolVersion,
} from "#lib/serverMediatedProtocol";

const sha = "ab1234567890abcdef1234567890abcdef123456";
const secret = "0".repeat(serverInviteSecretLength);

test("pairing codes are normalised while preserving the public locator and private secret", () => {
    const code = formatPairingCode(sha, secret);

    expect(code).toHaveLength(6);
    expect([...code].every((character) => pairingCodeAlphabet.includes(character))).toBe(true);
    expect(parsePairingCode(`${code.slice(0, 3).toLowerCase()} ${code.slice(3)}`)).toEqual({
        locator: "AB",
        secret,
        normalized: code,
    });
    expect(() => parsePairingCode("AB123")).toThrow("Enter the six-character server pairing code.");
});

test("pairing-code secret capacity is derived from the display alphabet", () => {
    const secretValueCount = BigInt(pairingCodeAlphabet.length) ** 6n / 256n;
    const highestSecret = (secretValueCount - 1n)
        .toString(36)
        .toUpperCase()
        .padStart(serverInviteSecretLength, "0");
    const code = formatPairingCode(sha, highestSecret);
    const generatedSecret = generateInviteSecret();
    const generatedCode = formatPairingCode(sha, generatedSecret);

    expect(parsePairingCode(code)).toMatchObject({ secret: highestSecret });
    expect(parseHostToServerMessage(JSON.stringify({
        v: serverSignalProtocolVersion,
        type: "register-invite",
        secret: highestSecret,
    }))).toEqual({
        v: serverSignalProtocolVersion,
        type: "register-invite",
        secret: highestSecret,
    });
    expect(parsePairingCode(generatedCode)).toMatchObject({ secret: generatedSecret });
    expect(generatedSecret).toHaveLength(serverInviteSecretLength);

    const outOfRangeSecret = secretValueCount.toString(36).toUpperCase().padStart(serverInviteSecretLength, "0");
    expect(() => formatPairingCode(sha, outOfRangeSecret))
        .toThrow("The server pairing code could not be created.");
});

test("pairing-code punctuation is retained while group spacing is ignored", () => {
    const punctuation = [...pairingCodeAlphabet].find((character) => !/[A-Z0-9]/.test(character));
    if (!punctuation) return;
    const codeWithPunctuation = Array.from({ length: 256 }, (_, locator) => {
        const hashPrefix = locator.toString(16).padStart(2, "0");
        return formatPairingCode(`${hashPrefix}${sha.slice(2)}`, secret);
    }).find((code) => code.includes(punctuation));

    if (!codeWithPunctuation) throw new Error("No test code contained a punctuation character.");
    expect(parsePairingCode(codeWithPunctuation)).toMatchObject({
        normalized: codeWithPunctuation,
        secret,
    });
});

test("the 8-bit locator is diffused across all six pairing-code characters", () => {
    const codes = Array.from({ length: 256 }, (_, locator) => {
        const hashPrefix = locator.toString(16).padStart(2, "0");
        const code = formatPairingCode(`${hashPrefix}${sha.slice(2)}`, secret);
        expect(parsePairingCode(code)).toMatchObject({
            locator: hashPrefix.toUpperCase(),
            secret,
        });
        return code;
    });

    for (let position = 0; position < 6; position += 1) {
        expect(new Set(codes.map((code) => code[position])).size).toBeGreaterThan(1);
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
        v: serverSignalProtocolVersion,
        type: "offer",
        signal: "encoded-offer",
    }))).toEqual({ v: serverSignalProtocolVersion, type: "offer", signal: "encoded-offer" });
    expect(() => parseServerMediatedMessage(JSON.stringify({
        v: 1,
        type: "offer",
        signal: "encoded-offer",
    }))).toThrow("The signalling server sent an invalid message.");
    expect(() => parseServerMediatedMessage(JSON.stringify({
        v: serverSignalProtocolVersion,
        type: "offer",
        signal: "",
    }))).toThrow("The signalling server sent an invalid message.");
});
