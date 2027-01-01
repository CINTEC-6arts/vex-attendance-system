import * as QRCode from "qrcode";
import { decodeLiveSignalTokenBytes } from "#lib/liveSignal";
import { LiveSyncRole, type LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";

export type LivePairingMethod = "qr" | "manual";
export type LiveSyncNoticeState = "success" | "warning" | "info";

export type LiveSyncPresentationDependencies = {
    getRole(): LiveSyncRoleType | null;
    getPairingMethod(): LivePairingMethod;
    getLiveScanRunner(): (() => void) | null;
    isLiveCameraScanning(): boolean;
    hasLiveCameraStream(): boolean;
    startLiveCamera(): Promise<void>;
    stopCamera(): void;
    renderHostPeers(): void;
    liveSyncStatus: HTMLElement;
    liveSyncMessage: HTMLElement;
    livePairingMethod: HTMLElement;
    liveHostOfferText: HTMLTextAreaElement;
    liveClientAnswerText: HTMLTextAreaElement;
    liveQrPanel: HTMLElement;
    liveScannerPanel: HTMLElement;
    liveManualPanel: HTMLElement;
    liveSyncCanvas: HTMLCanvasElement;
    liveSyncVideo: HTMLElement;
    liveSyncDialog: HTMLDialogElement;
    regenerateLiveQrButton: HTMLButtonElement;
    liveHostOfferWrap: HTMLElement;
    liveHostAnswerForm: HTMLElement;
    liveClientOfferForm: HTMLElement;
    liveClientAnswerWrap: HTMLElement;
    hostButton: HTMLButtonElement;
    joinButton: HTMLButtonElement;
    disconnectButton: HTMLButtonElement;
    liveHostAnswerText: HTMLTextAreaElement;
    liveClientOfferText: HTMLTextAreaElement;
    liveHostPeerDialog: HTMLDialogElement;
    liveSyncSuccessMessage: HTMLElement;
    liveSyncSuccessIcon: HTMLElement;
    liveSyncSuccessDialog: HTMLDialogElement;
    syncToastMessage: HTMLElement;
    syncToast: HTMLElement;
    liveSyncIndicator: HTMLElement;
    liveSyncDeviceCount: HTMLElement;
    liveDeferredSyncStatus: HTMLElement;
};

export function createLiveSyncPresentation(dependencies: LiveSyncPresentationDependencies) {
    let toastTimer: number | null = null;

    function setLiveSyncStatus(message: string, connected: boolean = false): void {
        dependencies.liveSyncStatus.textContent = message;
        dependencies.liveSyncStatus.classList.toggle("connected", connected);
    }

    function updateLivePairingPresentation(): void {
        const role = dependencies.getRole();
        const method = dependencies.getPairingMethod();
        const manual = method === "manual";
        dependencies.livePairingMethod.dataset.mode = method;
        const signal = role === LiveSyncRole.HOST
            ? dependencies.liveHostOfferText.value
            : role === LiveSyncRole.CLIENT
                ? dependencies.liveClientAnswerText.value
                : "";
        dependencies.liveQrPanel.hidden = role === null || manual;
        dependencies.liveScannerPanel.hidden = role === null || manual;
        dependencies.liveManualPanel.hidden = role === null || !manual;
        dependencies.liveManualPanel.dataset.layout = manual
            && role === LiveSyncRole.HOST
            && Boolean(dependencies.liveHostOfferText.value)
            ? "split"
            : "single";
        dependencies.liveSyncCanvas.hidden = manual || !signal;
        dependencies.liveSyncVideo.hidden = manual || role === null;
        if (role === LiveSyncRole.HOST) {
            dependencies.regenerateLiveQrButton.setAttribute(
                "aria-label",
                manual ? "Generate a new offer" : "Generate new QR code",
            );
            dependencies.regenerateLiveQrButton.title = manual ? "Generate a new offer" : "Generate new QR code";
        }
        dependencies.liveHostOfferWrap.hidden = !manual
            || role !== LiveSyncRole.HOST
            || !dependencies.liveHostOfferText.value;
        dependencies.liveHostAnswerForm.hidden = !manual
            || role !== LiveSyncRole.HOST
            || !dependencies.liveHostOfferText.value;
        dependencies.liveClientOfferForm.hidden = !manual
            || role !== LiveSyncRole.CLIENT
            || Boolean(dependencies.liveClientAnswerText.value);
        dependencies.liveClientAnswerWrap.hidden = !manual
            || role !== LiveSyncRole.CLIENT
            || !dependencies.liveClientAnswerText.value;
        dependencies.renderHostPeers();
    }

    async function applyPairingMethod(): Promise<void> {
        updateLivePairingPresentation();
        const role = dependencies.getRole();
        if (role === null) return;
        if (dependencies.getPairingMethod() === "manual") {
            dependencies.stopCamera();
            updateLivePairingPresentation();
            return;
        }

        const signal = role === LiveSyncRole.HOST
            ? dependencies.liveHostOfferText.value
            : dependencies.liveClientAnswerText.value;
        if (signal) {
            await QRCode.toCanvas(dependencies.liveSyncCanvas, [{
                mode: "byte",
                data: decodeLiveSignalTokenBytes(signal),
            }], {
                errorCorrectionLevel: "L",
                margin: 2,
                width: 420,
            });
        }
        const scanRunner = dependencies.getLiveScanRunner();
        if (!dependencies.liveSyncDialog.open || !scanRunner
            || (dependencies.isLiveCameraScanning() && dependencies.hasLiveCameraStream())) return;
        await dependencies.startLiveCamera();
        scanRunner();
    }

    function showLiveSyncNotice(
        message: string,
        state: LiveSyncNoticeState = "success",
        icon: string = state === "success" ? "check_circle" : "info",
    ): void {
        dependencies.liveSyncSuccessMessage.textContent = message;
        dependencies.liveSyncSuccessIcon.textContent = icon;
        dependencies.liveSyncSuccessDialog.dataset.state = state;
        if (!dependencies.liveSyncSuccessDialog.open) dependencies.liveSyncSuccessDialog.showModal();
    }

    function showSyncToast(message: string, hasOverrides: boolean = false): void {
        dependencies.syncToastMessage.textContent = message;
        dependencies.syncToast.classList.toggle("has-overrides", hasOverrides);
        dependencies.syncToast.hidden = false;
        if (toastTimer !== null) window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => {
            dependencies.syncToast.hidden = true;
            toastTimer = null;
        }, 7000);
    }

    function setLiveSyncIndicator(active: boolean, detail: string, deviceCount: number = 0): void {
        const canManageHostPeers = dependencies.getRole() === LiveSyncRole.HOST;
        dependencies.liveSyncIndicator.hidden = !active && !canManageHostPeers;
        const label = canManageHostPeers ? `${detail}. View connected clients.` : detail;
        dependencies.liveSyncIndicator.setAttribute("aria-label", label);
        dependencies.liveSyncIndicator.title = label;
        dependencies.liveSyncDeviceCount.textContent = String(deviceCount);
    }

    function setDeferredSyncStatus(message: string): void {
        dependencies.liveDeferredSyncStatus.textContent = message;
        dependencies.liveDeferredSyncStatus.hidden = !message;
    }

    function resetFailedJoinUi(): void {
        dependencies.hostButton.disabled = false;
        dependencies.joinButton.disabled = false;
        dependencies.disconnectButton.disabled = true;
        dependencies.liveQrPanel.hidden = true;
        dependencies.liveScannerPanel.hidden = true;
        dependencies.liveSyncCanvas.hidden = true;
        dependencies.liveSyncVideo.hidden = true;
        dependencies.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
        setLiveSyncStatus("Live sync is disconnected");
        dependencies.liveHostOfferText.value = "";
        dependencies.liveHostAnswerText.value = "";
        dependencies.liveClientOfferText.value = "";
        dependencies.liveClientAnswerText.value = "";
        updateLivePairingPresentation();
    }

    function resetDisconnectedUi(): void {
        setLiveSyncIndicator(false, "Live sync inactive");
        setLiveSyncStatus("Live sync is disconnected");
        dependencies.liveSyncCanvas.hidden = true;
        dependencies.liveQrPanel.hidden = true;
        dependencies.liveScannerPanel.hidden = true;
        dependencies.liveSyncVideo.hidden = true;
        dependencies.regenerateLiveQrButton.hidden = true;
        dependencies.liveSyncMessage.textContent = "Choose whether this device is hosting or joining.";
        dependencies.disconnectButton.disabled = true;
        dependencies.hostButton.disabled = false;
        dependencies.joinButton.disabled = false;
        dependencies.liveHostOfferText.value = "";
        dependencies.liveHostAnswerText.value = "";
        dependencies.liveClientOfferText.value = "";
        dependencies.liveClientAnswerText.value = "";
        if (dependencies.liveHostPeerDialog.open) dependencies.liveHostPeerDialog.close();
        updateLivePairingPresentation();
    }

    return {
        setLiveSyncStatus,
        updateLivePairingPresentation,
        applyPairingMethod,
        showLiveSyncNotice,
        showSyncToast,
        setLiveSyncIndicator,
        setDeferredSyncStatus,
        resetFailedJoinUi,
        resetDisconnectedUi,
    };
}
