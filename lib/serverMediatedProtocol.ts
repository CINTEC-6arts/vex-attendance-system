export const serverDiscoveryRepository = "CINTEC-6arts/upload-bin";
export const serverDiscoveryBranch = "message-board";
export const serverHostPort = 43117;
export const serverGuestPort = 43118;
export const serverHostOrigin = `http://127.0.0.1:${serverHostPort}`;
export const serverDevelopmentOrigin = "http://127.0.0.1:5500";
export const serverDiscoveryMarker = "vex-live-session/v1";
export const serverInviteLifetimeMs = 30 * 60 * 1000;
export const serverSignalProtocolVersion = 1;
export const maxServerSignalLength = 64 * 1024;
export const serverInviteSecretLength = 5;

const inviteAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const pairingCodeAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789~!@#$%^&*=+<>?";
const pairingCodePattern = /^[A-Z0-9~!@#$%^&*=+<>?]{6}$/;
const inviteSecretPattern = /^[A-Z0-9]{5}$/;
const inviteSecretValueCount = 36n ** BigInt(serverInviteSecretLength);
const pairingCodeLocatorStates = 2n ** 8n;
const pairingCodeStateCount = inviteSecretValueCount * pairingCodeLocatorStates;
const pairingCodeMixMultiplier = 12_345_678_907n;
const pairingCodeMixInverse = modularInverse(pairingCodeMixMultiplier, pairingCodeStateCount);

export type PairingCode = {
    locator: string;
    secret: string;
    normalized: string;
};

export type ServerDiscoveryRecord = {
    sha: string;
    tunnelUrl: string;
    createdAt: string;
    expiresAt: string;
};

export type HostToServerMessage =
    | { v: 1; type: "host-auth"; ticket: string }
    | { v: 1; type: "register-invite"; secret: string }
    | { v: 1; type: "offer"; guestId: string; signal: string }
    | { v: 1; type: "peer-connected"; guestId: string }
    | { v: 1; type: "cancel-guest"; guestId: string };

export type GuestToServerMessage =
    | { v: 1; type: "guest-auth"; code: string }
    | { v: 1; type: "answer"; guestId: string; signal: string }
    | { v: 1; type: "abort"; guestId: string };

export type ServerToClientMessage =
    | { v: 1; type: "host-ready"; discoverySha: string; expiresAt: string }
    | { v: 1; type: "invite-registered"; expiresAt: string }
    | { v: 1; type: "authenticated"; guestId: string }
    | { v: 1; type: "guest-joined"; guestId: string }
    | { v: 1; type: "guest-left"; guestId: string }
    | { v: 1; type: "offer"; signal: string }
    | { v: 1; type: "answer"; guestId: string; signal: string }
    | { v: 1; type: "connected" }
    | { v: 1; type: "error"; message: string };

export function generateInviteSecret(): string {
    let secret = "";
    const limit = Math.floor(256 / inviteAlphabet.length) * inviteAlphabet.length;
    while (secret.length < serverInviteSecretLength) {
        const bytes = crypto.getRandomValues(new Uint8Array(serverInviteSecretLength));
        for (const byte of bytes) {
            if (byte >= limit) continue;
            secret += inviteAlphabet[byte % inviteAlphabet.length];
            if (secret.length === serverInviteSecretLength) break;
        }
    }
    return secret;
}

export function formatPairingCode(discoverySha: string, secret: string): string {
    if (!/^[a-f0-9]{40}$/i.test(discoverySha) || !inviteSecretPattern.test(secret)) {
        throw new Error("The server pairing code could not be created.");
    }
    const locator = BigInt(Number.parseInt(discoverySha.slice(0, 2), 16));
    const secretValue = BigInt(Number.parseInt(secret, 36));
    const packedValue = secretValue * pairingCodeLocatorStates + locator;
    // The reversible permutation diffuses locator changes across the displayed digits.
    const mixedValue = packedValue * pairingCodeMixMultiplier % pairingCodeStateCount;
    return encodePairingCodeValue(mixedValue);
}

export function parsePairingCode(value: string): PairingCode {
    const normalized = value.trim().replace(/[\s-]/g, "").toUpperCase();
    if (!pairingCodePattern.test(normalized)) {
        throw new Error("Enter the six-character server pairing code.");
    }
    let mixedValue = 0n;
    for (const character of normalized) {
        const digit = pairingCodeAlphabet.indexOf(character);
        mixedValue = mixedValue * BigInt(pairingCodeAlphabet.length) + BigInt(digit);
    }
    if (mixedValue >= pairingCodeStateCount) {
        throw new Error("Enter the six-character server pairing code.");
    }
    const packedValue = mixedValue * pairingCodeMixInverse % pairingCodeStateCount;
    const locator = Number(packedValue % pairingCodeLocatorStates).toString(16).padStart(2, "0").toUpperCase();
    const secret = Number(packedValue / pairingCodeLocatorStates).toString(36).toUpperCase().padStart(serverInviteSecretLength, "0");
    return {
        locator,
        secret,
        normalized,
    };
}

function encodePairingCodeValue(value: bigint): string {
    const characters = Array.from({ length: 6 }, () => pairingCodeAlphabet[0]);
    let remaining = value;
    for (let index = characters.length - 1; index >= 0; index -= 1) {
        const digit = Number(remaining % BigInt(pairingCodeAlphabet.length));
        characters[index] = pairingCodeAlphabet[digit];
        remaining /= BigInt(pairingCodeAlphabet.length);
    }
    if (remaining !== 0n) throw new Error("The server pairing code could not be created.");
    return characters.join("");
}

function modularInverse(value: bigint, modulus: bigint): bigint {
    let oldRemainder = modulus;
    let remainder = value;
    let oldCoefficient = 0n;
    let coefficient = 1n;
    while (remainder !== 0n) {
        const quotient = oldRemainder / remainder;
        [oldRemainder, remainder] = [remainder, oldRemainder - quotient * remainder];
        [oldCoefficient, coefficient] = [coefficient, oldCoefficient - quotient * coefficient];
    }
    if (oldRemainder !== 1n) throw new Error("The server pairing code could not be created.");
    return (oldCoefficient % modulus + modulus) % modulus;
}

export function createDiscoveryCommitMessage(
    tunnelUrl: string,
    createdAt: Date,
    expiresAt: Date,
): string {
    const safeTunnelUrl = validateTunnelUrl(tunnelUrl);
    const lifetime = expiresAt.getTime() - createdAt.getTime();
    if (!Number.isFinite(createdAt.getTime())
        || !Number.isFinite(expiresAt.getTime())
        || lifetime <= 0
        || lifetime > serverInviteLifetimeMs) {
        throw new Error("The server discovery expiry is invalid.");
    }
    return [
        serverDiscoveryMarker,
        `tunnel-url: ${safeTunnelUrl}`,
        `created-at: ${createdAt.toISOString()}`,
        `expires-at: ${expiresAt.toISOString()}`,
    ].join("\n");
}

export function parseDiscoveryCommit(
    sha: string,
    message: string,
    now: number = Date.now(),
): ServerDiscoveryRecord | null {
    if (!/^[a-f0-9]{40}$/i.test(sha)) return null;
    const lines = message.replace(/\r\n/g, "\n").split("\n");
    if (lines.length !== 4 || lines[0] !== serverDiscoveryMarker) return null;
    const tunnelUrlValue = lines[1].startsWith("tunnel-url: ")
        ? lines[1].slice("tunnel-url: ".length)
        : "";
    const createdAt = lines[2].startsWith("created-at: ")
        ? lines[2].slice("created-at: ".length)
        : "";
    const expiresAt = lines[3].startsWith("expires-at: ")
        ? lines[3].slice("expires-at: ".length)
        : "";
    let tunnelUrl: string;
    try {
        tunnelUrl = validateTunnelUrl(tunnelUrlValue);
    } catch {
        return null;
    }
    const createdAtMs = Date.parse(createdAt);
    const expiresAtMs = Date.parse(expiresAt);
    if (!Number.isFinite(createdAtMs)
        || !Number.isFinite(expiresAtMs)
        || createdAtMs > now + 5 * 60 * 1000
        || expiresAtMs <= now
        || expiresAtMs <= createdAtMs
        || expiresAtMs - createdAtMs > serverInviteLifetimeMs) return null;
    return { sha, tunnelUrl, createdAt, expiresAt };
}

export function validateTunnelUrl(value: string): string {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new Error("The server discovery record contains an invalid tunnel URL.");
    }
    if (url.protocol !== "https:"
        || !url.hostname.toLowerCase().endsWith(".trycloudflare.com")
        || url.username
        || url.password
        || url.port
        || url.pathname !== "/"
        || url.search
        || url.hash) {
        throw new Error("The server discovery record contains an invalid tunnel URL.");
    }
    return url.origin;
}

export function parseServerMediatedMessage(raw: string): ServerToClientMessage {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("The signalling server sent an invalid message.");
    }
    if (!isRecord(value) || value.v !== serverSignalProtocolVersion || typeof value.type !== "string") {
        throw new Error("The signalling server sent an invalid message.");
    }
    switch (value.type) {
        case "host-ready":
            if (isSha(value.discoverySha) && isIsoDate(value.expiresAt)) {
                return { v: 1, type: value.type, discoverySha: value.discoverySha, expiresAt: value.expiresAt };
            }
            break;
        case "invite-registered":
            if (isIsoDate(value.expiresAt)) return { v: 1, type: value.type, expiresAt: value.expiresAt };
            break;
        case "authenticated":
        case "guest-joined":
        case "guest-left":
            if (isGuestId(value.guestId)) return { v: 1, type: value.type, guestId: value.guestId };
            break;
        case "offer":
            if (isSignal(value.signal)) return { v: 1, type: value.type, signal: value.signal };
            break;
        case "answer":
            if (isGuestId(value.guestId) && isSignal(value.signal)) {
                return { v: 1, type: value.type, guestId: value.guestId, signal: value.signal };
            }
            break;
        case "connected":
            return { v: 1, type: value.type };
        case "error":
            if (typeof value.message === "string" && value.message.length <= 256) {
                return { v: 1, type: value.type, message: value.message };
            }
            break;
    }
    throw new Error("The signalling server sent an invalid message.");
}

export function parseHostToServerMessage(raw: string): HostToServerMessage {
    const value = parseClientMessage(raw);
    if (value.type === "host-auth"
        && typeof value.ticket === "string"
        && /^[A-Za-z0-9_-]{43}$/.test(value.ticket)) {
        return { v: 1, type: value.type, ticket: value.ticket };
    }
    if (value.type === "register-invite"
        && typeof value.secret === "string"
        && inviteSecretPattern.test(value.secret)) {
        return { v: 1, type: value.type, secret: value.secret };
    }
    if (value.type === "offer" && isGuestId(value.guestId) && isSignal(value.signal)) {
        return { v: 1, type: value.type, guestId: value.guestId, signal: value.signal };
    }
    if ((value.type === "peer-connected" || value.type === "cancel-guest")
        && isGuestId(value.guestId)) {
        return { v: 1, type: value.type, guestId: value.guestId };
    }
    throw new Error("The host sent an invalid signalling message.");
}

export function parseGuestToServerMessage(raw: string): GuestToServerMessage {
    const value = parseClientMessage(raw);
    if (value.type === "guest-auth" && typeof value.code === "string" && value.code.length <= 16) {
        return { v: 1, type: value.type, code: value.code };
    }
    if (value.type === "answer" && isGuestId(value.guestId) && isSignal(value.signal)) {
        return { v: 1, type: value.type, guestId: value.guestId, signal: value.signal };
    }
    if (value.type === "abort" && isGuestId(value.guestId)) {
        return { v: 1, type: value.type, guestId: value.guestId };
    }
    throw new Error("The guest sent an invalid signalling message.");
}

function parseClientMessage(raw: string): Record<string, unknown> {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("The client sent an invalid signalling message.");
    }
    if (!isRecord(value) || value.v !== serverSignalProtocolVersion || typeof value.type !== "string") {
        throw new Error("The client sent an invalid signalling message.");
    }
    return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSha(value: unknown): value is string {
    return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value);
}

function isGuestId(value: unknown): value is string {
    return typeof value === "string"
        && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value);
}

function isSignal(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= maxServerSignalLength;
}

function isIsoDate(value: unknown): value is string {
    return typeof value === "string" && Number.isFinite(Date.parse(value));
}
