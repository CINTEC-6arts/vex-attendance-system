import type { BrowserSyncCamera } from "#src/sync/snapshot/browserCamera";

export type QrSnapshotScannerOptions = {
    camera: BrowserSyncCamera;
    video: HTMLVideoElement;
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D | null;
    onPayload(payload: string): Promise<void>;
    onPayloadError(error: unknown): void;
    onScanError(error: unknown): void;
};

export class QrSnapshotScanner {
    private lastScannedPayload = "";
    private lastScannedAt = 0;

    constructor(private readonly options: QrSnapshotScannerOptions) {}

    start(): void {
        const BarcodeDetectorConstructor = window.BarcodeDetector;
        const detector = BarcodeDetectorConstructor
            ? new BarcodeDetectorConstructor({ formats: ["qr_code"] })
            : null;
        void this.scan(detector);
    }

    private async scan(detector: BarcodeDetector | null): Promise<void> {
        const { camera, video, canvas, context } = this.options;
        if (!camera.isScanning(false) || !camera.mediaStream
            || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        let rawValue: string | undefined;
        try {
            rawValue = await camera.detectQrCode(video, detector, canvas, context);
        } catch (scanError) {
            this.options.onScanError(scanError);
            return;
        }
        if (rawValue) {
            const now = Date.now();
            if (rawValue !== this.lastScannedPayload || now - this.lastScannedAt > 1500) {
                this.lastScannedPayload = rawValue;
                this.lastScannedAt = now;
                try {
                    await this.options.onPayload(rawValue);
                } catch (syncError) {
                    this.options.onPayloadError(syncError);
                }
            }
        }
        requestAnimationFrame(() => { void this.scan(detector); });
    }
}
