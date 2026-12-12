const proofInfo = new TextEncoder().encode("vex-attendance-live-sync-confidential-v1");

function proofMessage(eventId: string, sessionId: string, challenge: string): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(`${eventId}\u0000${sessionId}\u0000${challenge}`);
}

function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
    if (value.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    const padded = value.replace(/-/g, "+").replace(/_/g, "/")
        .padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function deriveLiveSyncProofKey(
    keyBytes: Uint8Array<ArrayBuffer>,
    eventId: string,
): Promise<CryptoKey> {
    const keyMaterial = await crypto.subtle.importKey("raw", keyBytes, "HKDF", false, ["deriveKey"]);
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
