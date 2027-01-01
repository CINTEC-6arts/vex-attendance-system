import type { ParsedSyncPayload } from "#lib/syncTypes";
import { liveSnapshotPrefix } from "#lib/liveSyncMessage";
import type { BrowserSyncCamera } from "#src/sync/snapshot/browserCamera";

export function isSupportedSyncPayloadText(value: string): boolean {
    const raw = value.startsWith(liveSnapshotPrefix) ? value.slice(liveSnapshotPrefix.length) : value;
    let payload: unknown;
    try {
        payload = JSON.parse(raw);
    } catch {
        return false;
    }
    if (!payload || typeof payload !== "object") return false;
    const parsed = payload as Partial<ParsedSyncPayload>;
    return parsed.v === 6
        && (parsed.m === "confidential" || parsed.m === "permissive")
        && typeof parsed.e === "string"
        && typeof parsed.h === "string"
        && typeof parsed.s === "string";
}

export type LiveQrScannerDependencies = {
    camera: BrowserSyncCamera;
    video: HTMLVideoElement;
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D | null;
    getPairingMethod(): "qr" | "manual";
    handleLiveSignal(bytes: Uint8Array): Promise<boolean>;
    applySyncPayload(raw: string): Promise<void>;
    showError(error: unknown): void;
    onScanError(error: unknown): void;
};

export function createLiveQrScanner(dependencies: LiveQrScannerDependencies) {
    let lastScannedPayload = "";
    let lastScannedAt = 0;

    async function scan(): Promise<void> {
        if (!dependencies.camera.isScanning(true)
            || !dependencies.camera.mediaStream
            || dependencies.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        let detected: { data: string; bytes: Uint8Array } | undefined;
        try {
            detected = dependencies.camera.detectLiveQrCode(
                dependencies.video,
                dependencies.canvas,
                dependencies.context,
            );
        } catch (scanError) {
            dependencies.onScanError(scanError);
            return;
        }
        if (!dependencies.camera.isScanning(true) || dependencies.getPairingMethod() !== "qr") return;
        if (detected) {
            const now = Date.now();
            const scanKey = detected.bytes.join(",");
            if (scanKey !== lastScannedPayload || now - lastScannedAt > 1500) {
                lastScannedPayload = scanKey;
                lastScannedAt = now;
                try {
                    if (!await dependencies.handleLiveSignal(detected.bytes)
                        && isSupportedSyncPayloadText(detected.data)) {
                        await dependencies.applySyncPayload(detected.data);
                    }
                } catch (syncError) {
                    dependencies.showError(syncError);
                }
            }
        }
        requestAnimationFrame(() => { void scan(); });
    }

    function run(): void {
        void scan();
    }

    return { run };
}
