import { LiveSyncRole, type LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";

export type LiveSyncDialogDependencies = {
    getRole(): LiveSyncRoleType | null;
    getPairingMethod(): "qr" | "manual";
    hasClientPeer(): boolean;
    hasHostPeers(): boolean;
    setLiveScanRunner(runner: (() => void) | null): void;
    syncMethodDialog: HTMLDialogElement;
    liveSyncDialog: HTMLDialogElement;
    liveSyncCanvas: HTMLElement;
    liveSyncVideo: HTMLElement;
    hostButton: HTMLButtonElement;
    joinButton: HTMLButtonElement;
    disconnectButton: HTMLButtonElement;
    regenerateLiveQrButton: HTMLButtonElement;
    liveSyncMessage: HTMLElement;
    liveSyncStatus: HTMLElement;
    refreshDeferredStatus(): Promise<void>;
    lockOrientation(): Promise<void>;
    updatePairingPresentation(): void;
    broadcastDeviceCount(force?: boolean): void;
    createHostOffer(): Promise<void>;
    applyPairingMethod(): Promise<void>;
    runLiveScanner(): void;
    showError(message: string): void;
};

export function createLiveSyncDialog(dependencies: LiveSyncDialogDependencies) {
    async function open(): Promise<void> {
        dependencies.syncMethodDialog.close();
        dependencies.liveSyncDialog.showModal();
        void dependencies.refreshDeferredStatus().catch((syncError) => {
            dependencies.showError(syncError instanceof Error ? syncError.message : String(syncError));
        });
        void dependencies.lockOrientation();
        const role = dependencies.getRole();
        if (role === null) {
            dependencies.liveSyncCanvas.hidden = true;
            dependencies.liveSyncVideo.hidden = true;
            dependencies.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
        } else {
            const isHost = role === LiveSyncRole.HOST;
            dependencies.hostButton.disabled = true;
            dependencies.joinButton.disabled = true;
            dependencies.disconnectButton.disabled = false;
            dependencies.liveSyncCanvas.hidden = false;
            dependencies.liveSyncVideo.hidden = false;
            dependencies.liveSyncMessage.textContent = !isHost && !dependencies.hasClientPeer()
                ? "Scan the host's fresh offer to reconnect this device."
                : dependencies.liveSyncStatus.textContent || "";
            dependencies.regenerateLiveQrButton.hidden = !isHost;
            dependencies.regenerateLiveQrButton.setAttribute(
                "aria-label",
                dependencies.getPairingMethod() === "qr" ? "Generate new QR code" : "Generate a new offer",
            );
            dependencies.regenerateLiveQrButton.title = dependencies.getPairingMethod() === "qr"
                ? "Generate new QR code"
                : "Generate a new offer";
        }
        dependencies.updatePairingPresentation();
        if (role === LiveSyncRole.HOST) dependencies.broadcastDeviceCount(true);
        dependencies.setLiveScanRunner(dependencies.runLiveScanner);
        if (role === LiveSyncRole.HOST && !dependencies.hasHostPeers()) {
            await dependencies.createHostOffer();
            return;
        }
        await dependencies.applyPairingMethod();
    }

    return { open };
}
