export type DeferredLiveSyncEnvelope = {
    v: 1;
    id: string;
    eventId: string;
    datasetHash: string;
    senderDeviceId: string;
    recipientDeviceId: string;
    hostSessionId: string;
    sequence: number;
    iv: string;
    ciphertext: string;
};

export type DeferredLiveSyncMetadata = Omit<DeferredLiveSyncEnvelope, "iv" | "ciphertext">;

type DeferredDirection = "inbox" | "outbox";

type StoredDeferredLiveSyncEnvelope = {
    id: string;
    direction: DeferredDirection;
    eventId: string;
    sequence: number;
    savedAt: number;
    envelope: DeferredLiveSyncEnvelope;
};

const databaseName = "vex-live-sync-deferred";
const databaseVersion = 1;
const storeName = "snapshots";
const maximumSnapshotsPerEvent = 256;
const maximumCiphertextLength = 6_000_000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const deferredKeyInfo = textEncoder.encode("vex-attendance-live-sync-deferred-v1");
let databasePromise: Promise<IDBDatabase> | null = null;

function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) {
        throw new Error("The deferred live-sync update contains invalid encoding.");
    }
    const padded = value.replace(/-/g, "+").replace(/_/g, "/")
        .padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}

function getAdditionalData(metadata: DeferredLiveSyncMetadata): Uint8Array<ArrayBuffer> {
    return textEncoder.encode(JSON.stringify([
        metadata.v,
        metadata.id,
        metadata.eventId,
        metadata.datasetHash,
        metadata.senderDeviceId,
        metadata.recipientDeviceId,
        metadata.hostSessionId,
        metadata.sequence,
    ]));
}

function getStoredId(direction: DeferredDirection, id: string): string {
    return `${direction}:${id}`;
}

function openDatabase(): Promise<IDBDatabase> {
    if (databasePromise) return databasePromise;
    if (typeof indexedDB === "undefined") {
        return Promise.reject(new Error("This browser does not support deferred live-sync storage."));
    }
    const requestPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName, databaseVersion);
        request.addEventListener("upgradeneeded", () => {
            const database = request.result;
            if (!database.objectStoreNames.contains(storeName)) {
                const store = database.createObjectStore(storeName, { keyPath: "id" });
                store.createIndex("eventId", "eventId", { unique: false });
            }
        });
        request.addEventListener("success", () => {
            const database = request.result;
            database.addEventListener("versionchange", () => {
                database.close();
                databasePromise = null;
            });
            resolve(database);
        }, { once: true });
        request.addEventListener("error", () => {
            reject(request.error || new Error("Could not open deferred live-sync storage."));
        }, { once: true });
        request.addEventListener("blocked", () => {
            reject(new Error("Deferred live-sync storage is blocked by another open tab."));
        }, { once: true });
    });
    const openPromise = requestPromise.catch((storageError: unknown) => {
        databasePromise = null;
        throw storageError;
    });
    databasePromise = openPromise;
    return openPromise;
}

function isDeferredLiveSyncMetadata(value: unknown): value is DeferredLiveSyncMetadata {
    if (!value || typeof value !== "object") return false;
    const metadata = value as Partial<DeferredLiveSyncMetadata>;
    return metadata.v === 1
        && typeof metadata.id === "string" && metadata.id.length > 0 && metadata.id.length <= 1024
        && typeof metadata.eventId === "string" && metadata.eventId.length > 0 && metadata.eventId.length <= 128
        && typeof metadata.datasetHash === "string" && /^[0-9a-f]{64}$/i.test(metadata.datasetHash)
        && typeof metadata.senderDeviceId === "string"
        && metadata.senderDeviceId.length > 0 && metadata.senderDeviceId.length <= 128
        && typeof metadata.recipientDeviceId === "string"
        && metadata.recipientDeviceId.length > 0 && metadata.recipientDeviceId.length <= 128
        && typeof metadata.hostSessionId === "string"
        && metadata.hostSessionId.length > 0 && metadata.hostSessionId.length <= 128
        && Number.isSafeInteger(metadata.sequence) && (metadata.sequence || 0) > 0;
}

export function isDeferredLiveSyncEnvelope(value: unknown): value is DeferredLiveSyncEnvelope {
    if (!isDeferredLiveSyncMetadata(value)) return false;
    const envelope = value as Partial<DeferredLiveSyncEnvelope>;
    return typeof envelope.iv === "string"
        && /^[A-Za-z0-9_-]{16}$/.test(envelope.iv)
        && typeof envelope.ciphertext === "string"
        && envelope.ciphertext.length >= 22
        && envelope.ciphertext.length <= maximumCiphertextLength
        && /^[A-Za-z0-9_-]+$/.test(envelope.ciphertext);
}

export async function deriveDeferredLiveSyncKey(
    keyBytes: Uint8Array,
    eventId: string,
): Promise<CryptoKey> {
    if (!eventId || eventId.length > 128 || !keyBytes.length) {
        throw new Error("Cannot derive a deferred live-sync key for this event.");
    }
    const keyBytesCopy = new Uint8Array(new ArrayBuffer(keyBytes.byteLength));
    keyBytesCopy.set(keyBytes);
    const keyMaterial = await crypto.subtle.importKey("raw", keyBytesCopy, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: textEncoder.encode(eventId),
            info: deferredKeyInfo,
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
    );
}

export function createDeferredLiveSyncEnvelopeId(
    eventId: string,
    senderDeviceId: string,
    recipientDeviceId: string,
    hostSessionId: string,
): string {
    return toBase64Url(textEncoder.encode(JSON.stringify([
        eventId,
        senderDeviceId,
        recipientDeviceId,
        hostSessionId,
    ])));
}

export async function encryptDeferredLiveSyncSnapshot(
    snapshot: string,
    key: CryptoKey,
    metadata: DeferredLiveSyncMetadata,
): Promise<DeferredLiveSyncEnvelope> {
    if (!isDeferredLiveSyncMetadata(metadata)) {
        throw new Error("The deferred live-sync update metadata is invalid.");
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: getAdditionalData(metadata) },
        key,
        textEncoder.encode(snapshot),
    );
    const envelope: DeferredLiveSyncEnvelope = {
        ...metadata,
        iv: toBase64Url(iv),
        ciphertext: toBase64Url(new Uint8Array(ciphertext)),
    };
    if (!isDeferredLiveSyncEnvelope(envelope)) {
        throw new Error("The encrypted deferred live-sync update is too large.");
    }
    return envelope;
}

export async function decryptDeferredLiveSyncSnapshot(
    envelope: DeferredLiveSyncEnvelope,
    key: CryptoKey,
): Promise<string> {
    if (!isDeferredLiveSyncEnvelope(envelope)) {
        throw new Error("The deferred live-sync update is invalid.");
    }
    const plaintext = await crypto.subtle.decrypt(
        {
            name: "AES-GCM",
            iv: fromBase64Url(envelope.iv),
            additionalData: getAdditionalData(envelope),
        },
        key,
        fromBase64Url(envelope.ciphertext),
    );
    return textDecoder.decode(plaintext);
}

export async function saveDeferredLiveSyncSnapshot(
    direction: DeferredDirection,
    envelope: DeferredLiveSyncEnvelope,
): Promise<void> {
    if (!isDeferredLiveSyncEnvelope(envelope)) {
        throw new Error("Cannot save an invalid deferred live-sync update.");
    }
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(storeName, "readwrite");
        const store = transaction.objectStore(storeName);
        let operationError: Error | null = null;
        const recordId = getStoredId(direction, envelope.id);
        const existingRequest = store.get(recordId);
        existingRequest.addEventListener("success", () => {
            const existing = existingRequest.result as StoredDeferredLiveSyncEnvelope | undefined;
            if (existing && existing.sequence >= envelope.sequence) return;
            const save = (): void => {
                const record: StoredDeferredLiveSyncEnvelope = {
                    id: recordId,
                    direction,
                    eventId: envelope.eventId,
                    sequence: envelope.sequence,
                    savedAt: Date.now(),
                    envelope,
                };
                store.put(record);
            };
            if (existing) {
                save();
                return;
            }
            const recordsRequest = store.index("eventId").getAll(envelope.eventId);
            recordsRequest.addEventListener("success", () => {
                const directionCount = (recordsRequest.result as StoredDeferredLiveSyncEnvelope[])
                    .filter((record) => record.direction === direction).length;
                if (directionCount >= maximumSnapshotsPerEvent) {
                    operationError = new Error(
                        "Too many deferred live-sync updates are stored for this event. Reconcile them before sending more.",
                    );
                    transaction.abort();
                    return;
                }
                save();
            }, { once: true });
            recordsRequest.addEventListener("error", () => {
                operationError = recordsRequest.error
                    || new Error("Could not check deferred live-sync storage capacity.");
                transaction.abort();
            }, { once: true });
        }, { once: true });
        existingRequest.addEventListener("error", () => {
            operationError = existingRequest.error
                || new Error("Could not read deferred live-sync storage.");
            transaction.abort();
        }, { once: true });
        transaction.addEventListener("complete", () => resolve(), { once: true });
        transaction.addEventListener("abort", () => {
            reject(operationError || transaction.error || new Error("Could not save the deferred live-sync update."));
        }, { once: true });
        transaction.addEventListener("error", () => {
            reject(operationError || transaction.error || new Error("Could not save the deferred live-sync update."));
        }, { once: true });
    });
}

export async function listDeferredLiveSyncSnapshots(
    direction: DeferredDirection,
    eventId: string,
    recipientDeviceId?: string,
): Promise<DeferredLiveSyncEnvelope[]> {
    if (!eventId) return [];
    const database = await openDatabase();
    const records = await new Promise<StoredDeferredLiveSyncEnvelope[]>((resolve, reject) => {
        const transaction = database.transaction(storeName, "readonly");
        const request = transaction.objectStore(storeName).index("eventId").getAll(eventId);
        request.addEventListener("success", () => {
            resolve(request.result as StoredDeferredLiveSyncEnvelope[]);
        }, { once: true });
        request.addEventListener("error", () => {
            reject(request.error || new Error("Could not read deferred live-sync updates."));
        }, { once: true });
    });
    return records
        .filter((record) => record.direction === direction
            && (!recipientDeviceId || record.envelope.recipientDeviceId === recipientDeviceId))
        .sort((left, right) => left.savedAt - right.savedAt)
        .map((record) => record.envelope);
}

export async function deleteDeferredLiveSyncSnapshot(
    direction: DeferredDirection,
    id: string,
): Promise<void> {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(storeName, "readwrite");
        transaction.objectStore(storeName).delete(getStoredId(direction, id));
        transaction.addEventListener("complete", () => resolve(), { once: true });
        transaction.addEventListener("abort", () => {
            reject(transaction.error || new Error("Could not remove the reconciled live-sync update."));
        }, { once: true });
        transaction.addEventListener("error", () => {
            reject(transaction.error || new Error("Could not remove the reconciled live-sync update."));
        }, { once: true });
    });
}

export async function countDeferredLiveSyncSnapshots(
    direction: DeferredDirection,
    eventId: string,
    recipientDeviceId?: string,
): Promise<number> {
    return (await listDeferredLiveSyncSnapshots(direction, eventId, recipientDeviceId)).length;
}
