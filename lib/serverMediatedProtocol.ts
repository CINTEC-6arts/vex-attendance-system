export const serverDiscoveryRepository = "CINTEC-6arts/upload-bin";
export const serverDiscoveryBranch = "message-board";
export const serverHostPort = 43117;
export const serverGuestPort = 43118;
export const serverHostOrigin = `http://127.0.0.1:${serverHostPort}`;
export const serverDevelopmentOrigin = "http://127.0.0.1:5500";
export const serverPublishedOrigin = "https://cintec-6arts.github.io";
export const serverDiscoveryMarker = "vex-live-session";
export const serverInviteLifetimeMs = 30 * 60 * 1000;
export const maxServerSignalLength = 64 * 1024;

export const pairingCodeAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789~!@#$%^&*=+?-/;";
const pairingCodeSymbols = validatePairingCodeAlphabet(pairingCodeAlphabet);
const pairingCodeSymbolIndexes = new Map(pairingCodeSymbols.map((symbol, index) => [symbol, index]));
const inviteSecretAlphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const pairingCodeLength = 6;
const pairingCodeLocatorStates = 2n ** 8n;
const pairingCodeCapacity = BigInt(pairingCodeSymbols.length) ** BigInt(pairingCodeLength);
// Leave fewer than one locator's worth of codewords unused.
const inviteSecretValueCount = pairingCodeCapacity / pairingCodeLocatorStates;
if (inviteSecretValueCount === 0n) {
    throw new Error("The pairing-code alphabet is too small to encode the discovery locator.");
}
export const serverInviteSecretLength = (inviteSecretValueCount - 1n).toString(36).length;
const pairingCodeStateCount = inviteSecretValueCount * pairingCodeLocatorStates;
const pairingCodeMixMultiplier = findCoprimeMultiplier(pairingCodeStateCount);
const pairingCodeMixInverse = modularInverse(pairingCodeMixMultiplier, pairingCodeStateCount);

export enum ServerMediatedMessageType {
    HostAuth = "host-auth",
    RegisterInvite = "register-invite",
    Offer = "offer",
    PeerConnected = "peer-connected",
    CancelGuest = "cancel-guest",
    GuestAuth = "guest-auth",
    Answer = "answer",
    Abort = "abort",
    HostReady = "host-ready",
    InviteRegistered = "invite-registered",
    Authenticated = "authenticated",
    GuestJoined = "guest-joined",
    GuestLeft = "guest-left",
    Connected = "connected",
    Error = "error",
}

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
    | { type: ServerMediatedMessageType.HostAuth; ticket: string }
    | { type: ServerMediatedMessageType.RegisterInvite; secret: string }
    | { type: ServerMediatedMessageType.Offer; guestId: string; signal: string }
    | { type: ServerMediatedMessageType.PeerConnected; guestId: string }
    | { type: ServerMediatedMessageType.CancelGuest; guestId: string };

export type GuestToServerMessage =
    | { type: ServerMediatedMessageType.GuestAuth; code: string }
    | { type: ServerMediatedMessageType.Answer; guestId: string; signal: string }
    | { type: ServerMediatedMessageType.Abort; guestId: string };

export type ServerToClientMessage =
    | { type: ServerMediatedMessageType.HostReady; discoverySha: string; expiresAt: string }
    | { type: ServerMediatedMessageType.InviteRegistered; expiresAt: string }
    | { type: ServerMediatedMessageType.Authenticated; guestId: string }
    | { type: ServerMediatedMessageType.GuestJoined; guestId: string }
    | { type: ServerMediatedMessageType.GuestLeft; guestId: string }
    | { type: ServerMediatedMessageType.Offer; signal: string }
    | { type: ServerMediatedMessageType.Answer; guestId: string; signal: string }
    | { type: ServerMediatedMessageType.Connected }
    | { type: ServerMediatedMessageType.Error; message: string };

export function generateInviteSecret(): string {
    return encodeInviteSecret(randomBigIntBelow(inviteSecretValueCount));
}

export function isValidServerInviteSecret(secret: string): boolean {
    if (secret.length !== serverInviteSecretLength) return false;
    const secretValue = decodeInviteSecret(secret);
    return secretValue !== null && secretValue < inviteSecretValueCount;
}

export function formatPairingCode(discoverySha: string, secret: string): string {
    if (!/^[a-f0-9]{40}$/i.test(discoverySha) || !isValidServerInviteSecret(secret)) {
        throw new Error("The server pairing code could not be created.");
    }
    const locator = BigInt(Number.parseInt(discoverySha.slice(0, 2), 16));
    const secretValue = decodeInviteSecret(secret);
    if (secretValue === null) throw new Error("The server pairing code could not be created.");
    const packedValue = secretValue * pairingCodeLocatorStates + locator;
    // The reversible permutation diffuses locator changes across the displayed digits.
    const mixedValue = packedValue * pairingCodeMixMultiplier % pairingCodeStateCount;
    return encodePairingCodeValue(mixedValue);
}

export function parsePairingCode(value: string): PairingCode {
    const normalized = value.replace(/\s/g, "").toUpperCase();
    if (normalized.length !== pairingCodeLength
        || [...normalized].some((character) => !pairingCodeSymbolIndexes.has(character))) {
        throw new Error("Enter the six-character server pairing code.");
    }
    let mixedValue = 0n;
    for (const character of normalized) {
        const digit = pairingCodeSymbolIndexes.get(character);
        if (digit === undefined) throw new Error("Enter the six-character server pairing code.");
        mixedValue = mixedValue * BigInt(pairingCodeSymbols.length) + BigInt(digit);
    }
    if (mixedValue >= pairingCodeStateCount) {
        throw new Error("Enter the six-character server pairing code.");
    }
    const packedValue = mixedValue * pairingCodeMixInverse % pairingCodeStateCount;
    const locator = Number(packedValue % pairingCodeLocatorStates).toString(16).padStart(2, "0").toUpperCase();
    const secret = encodeInviteSecret(packedValue / pairingCodeLocatorStates);
    return {
        locator,
        secret,
        normalized,
    };
}

function encodePairingCodeValue(value: bigint): string {
    const characters = Array.from({ length: pairingCodeLength }, () => pairingCodeSymbols[0]);
    let remaining = value;
    for (let index = characters.length - 1; index >= 0; index -= 1) {
        const digit = Number(remaining % BigInt(pairingCodeSymbols.length));
        characters[index] = pairingCodeSymbols[digit];
        remaining /= BigInt(pairingCodeSymbols.length);
    }
    if (remaining !== 0n) throw new Error("The server pairing code could not be created.");
    return characters.join("");
}

function encodeInviteSecret(value: bigint): string {
    return value.toString(36).toUpperCase().padStart(serverInviteSecretLength, "0");
}

function decodeInviteSecret(secret: string): bigint | null {
    let value = 0n;
    for (const character of secret) {
        const digit = inviteSecretAlphabet.indexOf(character);
        if (digit < 0) return null;
        value = value * 36n + BigInt(digit);
    }
    return value;
}

function randomBigIntBelow(maxExclusive: bigint): bigint {
    const bitLength = (maxExclusive - 1n).toString(2).length;
    const mask = (1n << BigInt(bitLength)) - 1n;
    const byteLength = Math.ceil(bitLength / 8);
    while (true) {
        const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
        let candidate = 0n;
        for (const byte of bytes) candidate = (candidate << 8n) | BigInt(byte);
        candidate &= mask;
        if (candidate < maxExclusive) return candidate;
    }
}

function validatePairingCodeAlphabet(alphabet: string): string[] {
    const symbols = [...alphabet];
    if (symbols.length < 3
        || symbols.length !== alphabet.length
        || new Set(symbols).size !== symbols.length
        || symbols.some((symbol) => !/^[!-~]$/.test(symbol) || symbol.toUpperCase() !== symbol)) {
        throw new Error("The pairing-code alphabet must contain at least three unique uppercase printable ASCII characters.");
    }
    return symbols;
}

function findCoprimeMultiplier(modulus: bigint): bigint {
    let candidate = 12_345_678_907n % modulus;
    if (candidate < 2n) candidate = 2n;
    while (greatestCommonDivisor(candidate, modulus) !== 1n) {
        candidate = candidate + 1n === modulus ? 1n : candidate + 1n;
    }
    return candidate;
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
    while (right !== 0n) {
        [left, right] = [right, left % right];
    }
    return left;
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
    if (!isRecord(value) || typeof value.type !== "string") {
        throw new Error("The signalling server sent an invalid message.");
    }
    switch (value.type) {
        case ServerMediatedMessageType.HostReady:
            if (isSha(value.discoverySha) && isIsoDate(value.expiresAt)) {
                return {
                    type: ServerMediatedMessageType.HostReady,
                    discoverySha: value.discoverySha,
                    expiresAt: value.expiresAt,
                };
            }
            break;
        case ServerMediatedMessageType.InviteRegistered:
            if (isIsoDate(value.expiresAt)) {
                return { type: ServerMediatedMessageType.InviteRegistered, expiresAt: value.expiresAt };
            }
            break;
        case ServerMediatedMessageType.Authenticated:
        case ServerMediatedMessageType.GuestJoined:
        case ServerMediatedMessageType.GuestLeft:
            if (isGuestId(value.guestId)) {
                return { type: value.type, guestId: value.guestId };
            }
            break;
        case ServerMediatedMessageType.Offer:
            if (isSignal(value.signal)) {
                return { type: ServerMediatedMessageType.Offer, signal: value.signal };
            }
            break;
        case ServerMediatedMessageType.Answer:
            if (isGuestId(value.guestId) && isSignal(value.signal)) {
                return {
                    type: ServerMediatedMessageType.Answer,
                    guestId: value.guestId,
                    signal: value.signal,
                };
            }
            break;
        case ServerMediatedMessageType.Connected:
            return { type: ServerMediatedMessageType.Connected };
        case ServerMediatedMessageType.Error:
            if (typeof value.message === "string" && value.message.length <= 256) {
                return { type: ServerMediatedMessageType.Error, message: value.message };
            }
            break;
    }
    throw new Error("The signalling server sent an invalid message.");
}

export function parseHostToServerMessage(raw: string): HostToServerMessage {
    const value = parseClientMessage(raw);
    if (value.type === ServerMediatedMessageType.HostAuth
        && typeof value.ticket === "string"
        && /^[A-Za-z0-9_-]{43}$/.test(value.ticket)) {
        return { type: ServerMediatedMessageType.HostAuth, ticket: value.ticket };
    }
    if (value.type === ServerMediatedMessageType.RegisterInvite
        && typeof value.secret === "string"
        && isValidServerInviteSecret(value.secret)) {
        return { type: ServerMediatedMessageType.RegisterInvite, secret: value.secret };
    }
    if (value.type === ServerMediatedMessageType.Offer && isGuestId(value.guestId) && isSignal(value.signal)) {
        return {
            type: ServerMediatedMessageType.Offer,
            guestId: value.guestId,
            signal: value.signal,
        };
    }
    if ((value.type === ServerMediatedMessageType.PeerConnected
        || value.type === ServerMediatedMessageType.CancelGuest)
        && isGuestId(value.guestId)) {
        return { type: value.type, guestId: value.guestId };
    }
    throw new Error("The host sent an invalid signalling message.");
}

export function parseGuestToServerMessage(raw: string): GuestToServerMessage {
    const value = parseClientMessage(raw);
    if (value.type === ServerMediatedMessageType.GuestAuth
        && typeof value.code === "string"
        && value.code.length <= 16) {
        return { type: ServerMediatedMessageType.GuestAuth, code: value.code };
    }
    if (value.type === ServerMediatedMessageType.Answer && isGuestId(value.guestId) && isSignal(value.signal)) {
        return {
            type: ServerMediatedMessageType.Answer,
            guestId: value.guestId,
            signal: value.signal,
        };
    }
    if (value.type === ServerMediatedMessageType.Abort && isGuestId(value.guestId)) {
        return { type: ServerMediatedMessageType.Abort, guestId: value.guestId };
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
    if (!isRecord(value) || typeof value.type !== "string") {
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
