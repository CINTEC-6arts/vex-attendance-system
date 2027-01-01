const proofInfo = new TextEncoder().encode("vex-attendance-live-sync-confidential-v1");

export type LiveAuthMessage = {
    eventId: string;
    sessionId: string;
    challenge: string;
    proof?: string;
};

export function parseLiveAuthMessage(raw: string): LiveAuthMessage {
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("The connected device sent invalid authentication data.");
    }
    if (!value || typeof value !== "object") {
        throw new Error("The connected device sent invalid authentication data.");
    }
    const message = value as Partial<LiveAuthMessage>;
    if (typeof message.eventId !== "string"
        || message.eventId.length > 128
        || typeof message.sessionId !== "string"
        || message.sessionId.length > 128
        || typeof message.challenge !== "string"
        || !/^[A-Za-z0-9_-]{32}$/.test(message.challenge)
        || (message.proof !== undefined
            && (typeof message.proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(message.proof)))) {
        throw new Error("The connected device sent invalid authentication data.");
    }
    return message as LiveAuthMessage;
}

function proofMessage(eventId: string, sessionId: string, challenge: string) {
    return new TextEncoder().encode(`${eventId}\u0000${sessionId}\u0000${challenge}`);
}

function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
    if (value.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    try {
        const padded = value.replace(/-/g, "+").replace(/_/g, "/")
            .padEnd(Math.ceil(value.length / 4) * 4, "=");
        const binary = atob(padded);
        const bytes = new Uint8Array(new ArrayBuffer(binary.length));
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
    } catch {
        return null;
    }
}

export async function deriveLiveSyncProofKey(
    keyBytes: Uint8Array,
    eventId: string,
): Promise<CryptoKey> {
    const keyBytesCopy = new Uint8Array(new ArrayBuffer(keyBytes.byteLength));
    keyBytesCopy.set(keyBytes);
    const keyMaterial = await crypto.subtle.importKey("raw", keyBytesCopy, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: new TextEncoder().encode(eventId),
            info: proofInfo,
        },
        keyMaterial,
        { name: "HMAC", hash: "SHA-256", length: 256 },
        false,
        ["sign", "verify"],
    );
}

export async function createLiveSyncProof(
    key: CryptoKey,
    eventId: string,
    sessionId: string,
    challenge: string,
): Promise<string> {
    const signature = await crypto.subtle.sign(
        "HMAC",
        key,
        proofMessage(eventId, sessionId, challenge),
    );
    return toBase64Url(new Uint8Array(signature));
}

export async function verifyLiveSyncProof(
    key: CryptoKey,
    eventId: string,
    sessionId: string,
    challenge: string,
    proof: string,
): Promise<boolean> {
    const signature = fromBase64Url(proof);
    if (!signature || signature.length !== 32) return false;
    return crypto.subtle.verify(
        "HMAC",
        key,
        signature,
        proofMessage(eventId, sessionId, challenge),
    );
}
