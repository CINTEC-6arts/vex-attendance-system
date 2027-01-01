import { QrSnapshotScanner } from "#src/sync/snapshot/qrScanner";
import type { BrowserSyncCamera } from "#src/sync/snapshot/browserCamera";

export type SnapshotDialogDependencies = {
    camera: BrowserSyncCamera;
    syncMethodDialog: HTMLDialogElement;
    syncDialog: HTMLDialogElement;
    syncMessage: HTMLElement;
    syncCanvas: HTMLCanvasElement;
    syncVideo: HTMLVideoElement;
    scanCanvas: HTMLCanvasElement;
    scanContext: CanvasRenderingContext2D | null;
    lockOrientation(): Promise<void>;
    refreshQr(): Promise<void>;
    startCamera(): Promise<void>;
    applyPayload(raw: string): Promise<void>;
    showError(message: string): void;
    onScanError(video: HTMLVideoElement, error: unknown): void;
};

export function createSnapshotDialog(dependencies: SnapshotDialogDependencies) {
    async function open(): Promise<void> {
        dependencies.syncMethodDialog.close();
        dependencies.syncMessage.textContent = "Preparing sync QR code and camera...";
        dependencies.syncCanvas.hidden = false;
        dependencies.syncVideo.hidden = false;
        dependencies.syncDialog.showModal();
        void dependencies.lockOrientation();
        await dependencies.refreshQr();
        await dependencies.startCamera();
        dependencies.syncMessage.textContent = "Show this QR code to another device or scan its QR code.";
        new QrSnapshotScanner({
            camera: dependencies.camera,
            video: dependencies.syncVideo,
            canvas: dependencies.scanCanvas,
            context: dependencies.scanContext,
            onPayload: dependencies.applyPayload,
            onPayloadError: (syncError) => {
                dependencies.showError(syncError instanceof Error ? syncError.message : String(syncError));
            },
            onScanError: (scanError) => dependencies.onScanError(dependencies.syncVideo, scanError),
        }).start();
    }

    return { open };
}
