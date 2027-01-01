import * as core from "#src/core";
import { bindPairingCodeSlots } from "#src/sync/ui/pairingCodeSlots";

export interface SyncUiActions {
    host(): void | Promise<void>;
    join(): void | Promise<void>;
    pairingMethodChanged(method: "qr" | "manual"): void | Promise<void>;
    submitClientOffer(signal: string): void | Promise<void>;
    submitHostAnswer(signal: string): void | Promise<void>;
    copyHostOffer(): void | Promise<void>;
    generateManualOffer(): void | Promise<void>;
    copyClientAnswer(): void | Promise<void>;
    deviceNameChanged(name: string): void;
    disconnect(): void;
    liveIndicatorClicked(): void;
    peerAction(action: "kick" | "downgrade", session: string): void | Promise<void>;
    regenerateLiveOffer(): void | Promise<void>;
    openSyncMethods(): void;
    chooseSnapshotSync(): void | Promise<void>;
    chooseLiveSync(): void | Promise<void>;
    chooseServerSync(): void | Promise<void>;
    startServerHost(): void | Promise<void>;
    joinServerGuest(code: string): void | Promise<void>;
    copyServerPairingCode(): void | Promise<void>;
    disconnectServerSync(): void;
    cameraChanged(live: boolean, deviceId: string): void | Promise<void>;
    closeSync(): void;
    backToMethods(fromSnapshot: boolean): void;
    closeLiveSync(): void;
    closeError(): void;
    retryError(): void;
    cancelError(): void;
    applySyncReview(): void | Promise<void>;
}

function showError(error: unknown): void {
    core.showErrorPopup(error instanceof Error ? error.message : String(error));
}

function run(action: () => void | Promise<void>): void {
    try {
        const result = action();
        if (result) void result.catch(showError);
    } catch (error) {
        showError(error);
    }
}

export function bindSyncUi(actions: SyncUiActions): void {
    core.hostWebRTCButton.addEventListener("click", () => run(actions.host));
    core.joinWebRTCButton.addEventListener("click", () => run(actions.join));
    core.livePairingMethodInputs.forEach((input) => {
        input.addEventListener("change", () => {
            if (input.checked) run(() => actions.pairingMethodChanged(input.value === "manual" ? "manual" : "qr"));
        });
    });
    core.liveClientOfferForm.addEventListener("submit", (event) => {
        event.preventDefault();
        run(() => actions.submitClientOffer(core.liveClientOfferText.value));
    });
    core.liveHostAnswerForm.addEventListener("submit", (event) => {
        event.preventDefault();
        run(async () => {
            await actions.submitHostAnswer(core.liveHostAnswerText.value);
            core.liveHostAnswerText.value = "";
        });
    });
    core.copyLiveHostOfferButton.addEventListener("click", () => run(actions.copyHostOffer));
    core.generateLiveManualOfferButton.addEventListener("click", () => run(actions.generateManualOffer));
    core.copyLiveClientAnswerButton.addEventListener("click", () => run(actions.copyClientAnswer));
    core.deviceNameInput.addEventListener("change", () => actions.deviceNameChanged(core.deviceNameInput.value));
    core.disconnectWebRTCButton.addEventListener("click", actions.disconnect);
    core.liveSyncIndicator.addEventListener("click", actions.liveIndicatorClicked);
    core.closeLiveHostPeersButton.addEventListener("click", () => core.liveHostPeerDialog.close());
    core.liveHostPeerList.addEventListener("click", (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const button = target.closest<HTMLButtonElement>("button[data-peer-action]");
        const session = button?.dataset.peerSession;
        const action = button?.dataset.peerAction;
        if (!button || !session || (action !== "kick" && action !== "downgrade")) return;
        run(() => actions.peerAction(action, session));
    });
    core.liveHostPeerDialog.addEventListener("cancel", () => core.liveHostPeerDialog.close());
    core.regenerateLiveQrButton.addEventListener("click", () => run(actions.regenerateLiveOffer));
    core.syncAttendanceButton.addEventListener("click", actions.openSyncMethods);
    core.chooseSnapshotSyncButton.addEventListener("click", () => run(actions.chooseSnapshotSync));
    core.chooseLiveSyncButton.addEventListener("click", () => run(actions.chooseLiveSync));
    core.chooseServerSyncButton.addEventListener("click", () => run(actions.chooseServerSync));
    core.serverSyncHostButton.addEventListener("click", () => run(actions.startServerHost));
    bindPairingCodeSlots(core.serverSyncCodeInput);
    core.serverSyncGuestForm.addEventListener("submit", (event) => {
        event.preventDefault();
        run(() => actions.joinServerGuest(core.serverSyncCodeInput.value));
    });
    core.copyServerSyncCodeButton.addEventListener("click", () => run(actions.copyServerPairingCode));
    core.serverSyncDisconnectButton.addEventListener("click", actions.disconnectServerSync);
    core.cameraSelect.addEventListener("change", () => run(() => actions.cameraChanged(false, core.cameraSelect.value)));
    core.liveCameraSelect.addEventListener("change", () => run(() => actions.cameraChanged(true, core.liveCameraSelect.value)));
    core.closeSyncButton.addEventListener("click", actions.closeSync);
    core.syncDialog.addEventListener("cancel", actions.closeSync);
    core.backSnapshotSyncButton.addEventListener("click", () => actions.backToMethods(true));
    core.closeSyncMethodButton.addEventListener("click", () => core.syncMethodDialog.close());
    core.syncMethodDialog.addEventListener("cancel", () => core.syncMethodDialog.close());
    core.closeLiveSyncButton.addEventListener("click", actions.closeLiveSync);
    core.liveSyncDialog.addEventListener("cancel", actions.closeLiveSync);
    core.backLiveSyncButton.addEventListener("click", () => actions.backToMethods(false));
    core.closeServerSyncButton.addEventListener("click", () => core.serverSyncDialog.close());
    core.serverSyncDialog.addEventListener("cancel", () => core.serverSyncDialog.close());
    core.backServerSyncButton.addEventListener("click", () => {
        core.serverSyncDialog.close();
        actions.openSyncMethods();
    });
    core.closeLiveSyncSuccessButton.addEventListener("click", () => core.liveSyncSuccessDialog.close());
    core.liveSyncSuccessDialog.addEventListener("cancel", () => core.liveSyncSuccessDialog.close());
    core.liveConflictPendingDialog.addEventListener("cancel", (event) => event.preventDefault());
    core.closeSyncReviewButton.addEventListener("click", () => core.syncReviewDialog.close());
    core.closeErrorButton.addEventListener("click", actions.closeError);
    core.retryErrorButton.addEventListener("click", actions.retryError);
    core.cancelErrorButton.addEventListener("click", actions.cancelError);
    core.errorDialog.addEventListener("cancel", (event) => {
        if (!core.errorDialogActions.hidden) {
            event.preventDefault();
            actions.cancelError();
        } else {
            core.errorDialog.close();
        }
    });
    core.applySyncReviewButton.addEventListener("click", () => run(actions.applySyncReview));
    core.syncReviewList.addEventListener("click", (event) => {
        const target = event.target as Element;
        const bulkButton = target.closest<HTMLButtonElement>(".sync-bulk-button");
        if (bulkButton) {
            const source = bulkButton.id === "choose-local-all" ? "local" : "incoming";
            core.syncReviewList.querySelectorAll<HTMLButtonElement>(".sync-choice-button").forEach((button) => {
                button.setAttribute("aria-pressed", button.dataset.syncSource === source ? "true" : "false");
            });
            return;
        }
        const button = target.closest<HTMLButtonElement>(".sync-choice-button");
        const key = button?.dataset.syncChoice;
        if (!button || !key) return;
        core.syncReviewList.querySelectorAll<HTMLButtonElement>(`.sync-choice-button[data-sync-choice="${CSS.escape(key)}"]`).forEach((option) => {
            option.setAttribute("aria-pressed", option === button ? "true" : "false");
        });
    });
}
