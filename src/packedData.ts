import { gunzipSync } from "fflate";
import {
    ARGON2_ALGORITHM,
    ARGON2_ITERATIONS,
    ARGON2_MEMORY_KIB,
    ARGON2_PARALLELISM,
} from "../lib/argon";
import { deriveLiveSyncProofKey } from "../lib/liveSyncAuth";
import { deriveDeferredLiveSyncKey } from "../lib/liveSyncDeferred";
import type { AccessTier, PackedEventArchive, PackedEventData } from "../lib/types";

export type PackedEventFiles = Map<string, Blob>;

export class PasswordCancelledError extends Error {
    constructor() {
        super("Password entry was cancelled.");
        this.name = "PasswordCancelledError";
    }
}

export class WrongPasswordError extends Error {
    constructor(eventName: string) {
        super(`The password for ${eventName} is incorrect.`);
        this.name = "WrongPasswordError";
    }
}

function ownedBytes(bytes: ArrayLike<number>): Uint8Array<ArrayBuffer> {
    const owned = new Uint8Array(bytes.length);
    owned.set(Uint8Array.from(bytes));
    return owned;
}

function hex(bytes: Uint8Array): string {
    return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(bytes: Uint8Array): Promise<string> {
    const owned = ownedBytes(bytes);
    const digest = await crypto.subtle.digest("SHA-256", owned);
    return hex(new Uint8Array(digest));
}

function fromHex(value: string, expectedLength?: number): Uint8Array<ArrayBuffer> {
    if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Invalid password verifier encoding.");
    const bytes = ownedBytes(value.match(/.{2}/g)!.map((byte) => parseInt(byte, 16)));
    if (expectedLength !== undefined && bytes.length !== expectedLength) {
        throw new Error("Invalid password verifier length.");
    }
    return bytes;
}

async function deriveKeyInWorker(
    password: string,
    salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
    const workerFile = import.meta.url.endsWith(".ts") ? "./argon2Worker.ts" : "./src/argon2Worker.js";
    const worker = new Worker(new URL(workerFile, import.meta.url), { type: "module" });
    return new Promise((resolve, reject) => {
        worker.addEventListener("message", (event: MessageEvent<{ key?: Uint8Array; error?: string }>) => {
            worker.terminate();
            if (event.data.error) {
                reject(new Error(`Argon2d key derivation failed: ${event.data.error}`));
                return;
            }
            if (!event.data.key) {
                reject(new Error("Argon2d worker returned no key."));
                return;
            }
            resolve(ownedBytes(event.data.key));
        }, { once: true });
        worker.addEventListener("error", (event) => {
            worker.terminate();
            reject(new Error(`Argon2d worker failed: ${event.message}`));
        }, { once: true });
        worker.postMessage({ password, salt });
    });
}

async function verifyPassword(
    eventName: string,
    dirName: string,
    archive: PackedEventArchive,
    password: string,
): Promise<Uint8Array<ArrayBuffer>> {
    const verifier = archive.passwordVerifier;
    if (!verifier) throw new Error(`Password verifier is missing for ${eventName}.`);
    if (
        verifier.algorithm !== ARGON2_ALGORITHM
        || verifier.memoryKiB !== ARGON2_MEMORY_KIB
        || verifier.iterations !== ARGON2_ITERATIONS
        || verifier.parallelism !== ARGON2_PARALLELISM
    ) {
        throw new Error(`Unsupported Argon2d parameters for ${eventName}.`);
    }
    const salt = fromHex(verifier.salt, 16);
    const iv = fromHex(verifier.iv, 12);
    const encryptedPhrase = fromHex(verifier.ciphertext);
    if (encryptedPhrase.length < 16) throw new Error("Invalid password verifier ciphertext.");
    const keyBytes = await deriveKeyInWorker(password, salt);
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
    try {
        const plaintext = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(dirName) },
            key,
            encryptedPhrase,
        );
        if (new TextDecoder().decode(plaintext) !== `VEX-PASSWORD-CHECK:${dirName}`) {
            throw new WrongPasswordError(eventName);
        }
    } catch {
        throw new WrongPasswordError(eventName);
    }
    return keyBytes;
}

async function readArchive(
    response: Response,
    archive: PackedEventArchive,
    onProgress?: (progress: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
    if (!response.body) {
        const bytes = ownedBytes(new Uint8Array(await response.arrayBuffer()));
        onProgress?.(1);
        return bytes;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        received += value.byteLength;
        chunks.push(value);
        onProgress?.(Math.min(received / archive.size, 1));
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return ownedBytes(bytes);
}

async function decryptPackedFile(
    bytes: Uint8Array,
    archive: PackedEventArchive,
    keyBytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
    if (bytes.length < 52) throw new Error("Invalid encrypted archive.");
    if (new TextDecoder().decode(bytes.slice(0, 8)) !== "VEXARG1\u0000") {
        throw new Error("Invalid encrypted archive format.");
    }
    if (!archive.passwordVerifier || hex(bytes.slice(8, 24)) !== archive.passwordVerifier.salt) {
        throw new Error("Archive encryption salt does not match its password verifier.");
    }

    const iv = ownedBytes(bytes.slice(24, 36));
    const authTag = ownedBytes(bytes.slice(-16));
    const ciphertext = ownedBytes(bytes.slice(36, -16));
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
    const combined = ownedBytes([...ciphertext, ...authTag]);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, combined);
    return new Uint8Array(plaintext);
}

function parseTar(tarBytes: Uint8Array): Map<string, Uint8Array> {
    const files = new Map<string, Uint8Array>();
    let offset = 0;
    while (offset + 512 <= tarBytes.length) {
        const header = tarBytes.slice(offset, offset + 512);
        if (header.every((byte) => byte === 0)) break;

        const decodeString = (start: number, length: number): string => {
            const end = header.indexOf(0, start);
            const limit = start + length;
            return new TextDecoder().decode(header.slice(start, end >= start && end < limit ? end : limit));
        };
        const name = decodeString(0, 100);
        const prefix = decodeString(345, 155);
        const size = parseInt(decodeString(124, 12).trim(), 8) || 0;
        const type = header[156];
        offset += 512;

        const pathName = prefix ? `${prefix}/${name}` : name;
        if (type === 0 || type === 48) {
            files.set(pathName.replace(/^\/+/, ""), tarBytes.slice(offset, offset + size));
        }
        offset += Math.ceil(size / 512) * 512;
    }
    return files;
}

export async function loadPackedEvent(
    event: PackedEventData,
    fetchArchive: (url: string, signal?: AbortSignal) => Promise<Response>,
    getPassword?: (event: PackedEventData) => string | null | Promise<string | null>,
    onArchiveDownloadProgress?: (progress: number) => void,
    requiredTier?: AccessTier,
): Promise<{
    tier: AccessTier;
    files: PackedEventFiles;
    liveSyncProofKey: CryptoKey | null;
    liveSyncDeferredKey: CryptoKey | null;
    requiresLiveSyncProof: boolean;
}> {
    const allCandidates: Array<[AccessTier, PackedEventArchive]> = [
        ["confidential", event.access.confidential],
        ...(event.access.permissive ? [["permissive", event.access.permissive] as [AccessTier, PackedEventArchive]] : []),
    ];
    const candidates = requiredTier
        ? allCandidates.filter(([tier]) => tier === requiredTier)
        : allCandidates;
    if (!candidates.length) throw new Error(`The ${requiredTier} archive is not available for ${event.eventName}.`);
    const requiresPassword = candidates.some(([, archive]) => archive.isEncrypted);
    const password = requiresPassword ? await getPassword?.(event) : "";
    if (password === null) throw new PasswordCancelledError();
    if (requiresPassword && !password) throw new WrongPasswordError(event.eventName);

    let selected: { tier: AccessTier; archive: PackedEventArchive; keyBytes?: Uint8Array<ArrayBuffer> } | undefined;
    for (const [tier, archive] of candidates) {
        if (!archive.isEncrypted) {
            selected = { tier, archive };
            break;
        }
        try {
            selected = {
                tier,
                archive,
                keyBytes: await verifyPassword(event.eventName, event.dirName, archive, password || ""),
            };
            break;
        } catch (error) {
            if (!(error instanceof WrongPasswordError)) throw error;
        }
    }
    if (!selected) throw new WrongPasswordError(event.eventName);

    const archive = selected.archive;
    const archiveUrl = `data/${encodeURIComponent(archive.artifactPath)}?v=${encodeURIComponent(archive.SHA256)}`;
    const response = await fetchArchive(archiveUrl);
    const archiveBytes = await readArchive(response, archive, onArchiveDownloadProgress);
    if (archiveBytes.byteLength !== archive.size) {
        throw new Error(
            `Archive size mismatch for ${event.eventName}: expected ${archive.size} bytes, received ${archiveBytes.byteLength}.`,
        );
    }
    if (await sha256(archiveBytes) !== archive.SHA256) {
        throw new Error(`Archive SHA-256 mismatch for ${event.eventName}.`);
    }
    const tarBytes = archive.isEncrypted
        ? await decryptPackedFile(
            archiveBytes,
            archive,
            selected.keyBytes!,
        )
        : archiveBytes;
    const tar = gunzipSync(tarBytes);
    const files = parseTar(tar);
    const requiresLiveSyncProof = selected.tier === "confidential" && selected.archive.isEncrypted;
    const liveSyncProofKey = requiresLiveSyncProof && selected.keyBytes
        ? await deriveLiveSyncProofKey(selected.keyBytes, event.dirName)
        : null;
    const liveSyncDeferredKey = selected.tier === "confidential" && selected.keyBytes
        ? await deriveDeferredLiveSyncKey(selected.keyBytes, event.dirName)
        : null;
    return {
        tier: selected.tier,
        liveSyncProofKey,
        liveSyncDeferredKey,
        requiresLiveSyncProof,
        files: new Map([...files].map(([fileName, bytes]) => {
            const mimeType = fileName.endsWith(".csv")
                ? "text/csv"
                : fileName.match(/\.(png|jpe?g|gif|webp)$/i)
                    ? "image/*"
                    : "application/octet-stream";
            const owned: Uint8Array<ArrayBuffer> = new Uint8Array(bytes.byteLength);
            owned.set(bytes);
            return [fileName, new Blob([owned.buffer], { type: mimeType })];
        })),
    };
}
