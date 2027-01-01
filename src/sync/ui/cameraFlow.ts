import type { BrowserSyncCamera } from "#src/sync/snapshot/browserCamera";

export type SyncCameraFlowDependencies = {
    camera: BrowserSyncCamera;
    syncVideo: HTMLVideoElement;
    liveSyncVideo: HTMLVideoElement;
    cameraSelect: HTMLSelectElement;
    cameraSelectWrap: HTMLElement;
    liveCameraSelect: HTMLSelectElement;
    liveCameraSelectWrap: HTMLElement;
    syncDialog: HTMLDialogElement;
    liveSyncDialog: HTMLDialogElement;
    syncMethodDialog: HTMLDialogElement;
    getLivePairingMethod(): "qr" | "manual";
    resetFailedLiveJoin(): void;
    showError(message: string): void;
};

export function createSyncCameraFlow(dependencies: SyncCameraFlowDependencies) {
    function stop(): void {
        dependencies.camera.stop();
        dependencies.syncVideo.srcObject = null;
        dependencies.liveSyncVideo.srcObject = null;
    }

    async function start(
        deviceId?: string,
        video: HTMLVideoElement = dependencies.syncVideo,
        select: HTMLSelectElement = dependencies.cameraSelect,
        selectWrap: HTMLElement = dependencies.cameraSelectWrap,
        live: boolean = false,
    ): Promise<void> {
        stop();
        await dependencies.camera.start({
            deviceId,
            video,
            select,
            selectWrap,
            live,
            canContinue: () => !live
                || (dependencies.liveSyncDialog.open && dependencies.getLivePairingMethod() === "qr"),
            onCameraFailure: () => {
                stop();
                dependencies.resetFailedLiveJoin();
            },
            onCameraEnded: () => {
                stop();
                dependencies.resetFailedLiveJoin();
                dependencies.showError("The selected video source stopped. Choose another camera to continue.");
            },
        });
    }

    function stopAfterScanError(video: HTMLVideoElement, scanError: unknown): void {
        stop();
        video.hidden = true;
        dependencies.resetFailedLiveJoin();
        dependencies.showError(scanError instanceof Error ? scanError.message : String(scanError));
    }

    function closeSnapshotDialog(): void {
        stop();
        dependencies.camera.unlockOrientation();
        dependencies.syncDialog.close();
    }

    function closeLiveDialog(): void {
        stop();
        dependencies.camera.unlockOrientation();
        dependencies.liveSyncDialog.close();
    }

    function backToMethods(fromSnapshot: boolean): void {
        stop();
        dependencies.camera.unlockOrientation();
        if (fromSnapshot) dependencies.syncDialog.close();
        else dependencies.liveSyncDialog.close();
        dependencies.syncMethodDialog.showModal();
    }

    return {
        stop,
        lockOrientation: () => dependencies.camera.lockOrientation(),
        unlockOrientation: () => dependencies.camera.unlockOrientation(),
        start,
        stopAfterScanError,
        closeSnapshotDialog,
        closeLiveDialog,
        backToMethods,
    };
}
