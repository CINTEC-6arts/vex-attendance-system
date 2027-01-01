import {
    decodeLiveSignalBytes,
    decodeLiveSignalPayload,
    type LiveSignalDescription,
} from "#lib/liveSignal";
import {
    LiveSyncRole,
    type LiveSyncRole as LiveSyncRoleType,
} from "#src/sync/live/shared/sessionStore";

export type LiveSignalHandlingDependencies = {
    joinOffer(payload: LiveSignalDescription): Promise<void>;
    acceptAnswer(payload: LiveSignalDescription): Promise<void>;
};

export function createLiveSignalHandler(dependencies: LiveSignalHandlingDependencies) {
    async function applySignal(payload: LiveSignalDescription): Promise<boolean> {
        if (payload.type === "offer") await dependencies.joinOffer(payload);
        else await dependencies.acceptAnswer(payload);
        return true;
    }

    async function handleQr(raw: string): Promise<boolean> {
        let payload: LiveSignalDescription;
        try {
            payload = decodeLiveSignalPayload(raw);
        } catch {
            return false;
        }
        return applySignal(payload);
    }

    async function handleQrBytes(raw: Uint8Array): Promise<boolean> {
        let payload: LiveSignalDescription;
        try {
            payload = decodeLiveSignalBytes(raw);
        } catch {
            return false;
        }
        return applySignal(payload);
    }

    async function handleManual(raw: string, expectedRole: LiveSyncRoleType): Promise<void> {
        const payload = decodeLiveSignalPayload(raw.trim());
        if (expectedRole === LiveSyncRole.CLIENT && payload.type === "offer") {
            await dependencies.joinOffer(payload);
            return;
        }
        if (expectedRole === LiveSyncRole.HOST && payload.type === "answer") {
            await dependencies.acceptAnswer(payload);
            return;
        }
        throw new Error(expectedRole === LiveSyncRole.CLIENT
            ? "Paste the host's WebRTC offer."
            : "Paste the guest's WebRTC answer.");
    }

    return {
        handleQr,
        handleQrBytes,
        handleManual,
    };
}
