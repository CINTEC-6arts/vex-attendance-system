import { LiveSyncRole, type LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { HostLiveSyncState } from "#src/sync/live/host/state";

export type LiveSyncActionsDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    getRole(): LiveSyncRoleType | null;
    setRole(role: LiveSyncRoleType): void;
    getPairingMethod(): "qr" | "manual";
    setPairingMethod(method: "qr" | "manual"): void;
    persistSession(): void;
    createHostOffer(): Promise<void>;
    applyPairingMethod(): Promise<void>;
    updatePairingPresentation(): void;
    resetFailedJoin(): void;
    setStatus(message: string): void;
    setMessage(message: string): void;
    prepareJoinUi(): void;
    setDeviceName(name: string): boolean;
    sendClientDeviceName(channel: RTCDataChannel, allowUpdate?: boolean): void;
    sendHostDeviceName(session: string, channel: RTCDataChannel): void;
    showHostPeers(): void;
    describeHost(deviceId: string, deviceName: string | null): string;
    showClientNotice(message: string): void;
    showError(message: string): void;
};

export function createLiveSyncActions(dependencies: LiveSyncActionsDependencies) {
    async function host(): Promise<void> {
        try {
            await dependencies.createHostOffer();
        } catch (liveError) {
            dependencies.setStatus("Live sync could not start");
            dependencies.showError(liveError instanceof Error ? liveError.message : String(liveError));
        }
    }

    async function join(): Promise<void> {
        dependencies.setRole(LiveSyncRole.CLIENT);
        dependencies.persistSession();
        dependencies.prepareJoinUi();
        dependencies.updatePairingPresentation();
        if (dependencies.getPairingMethod() === "manual") {
            dependencies.setStatus("Paste the host's WebRTC offer");
            dependencies.setMessage("Paste the host's offer below.");
            return;
        }
        dependencies.setStatus("Scan a host live-sync QR code");
        dependencies.setMessage("Scanning for a host live-sync offer.");
        try {
            await dependencies.applyPairingMethod();
        } catch (liveError) {
            dependencies.resetFailedJoin();
            throw liveError;
        }
    }

    async function pairingMethodChanged(method: "qr" | "manual"): Promise<void> {
        dependencies.setPairingMethod(method);
        await dependencies.applyPairingMethod();
    }

    function deviceNameChanged(name: string): void {
        if (!dependencies.setDeviceName(name)) return;
        const { clientState, hostState } = dependencies;
        const channel = clientState.channel;
        if (dependencies.getRole() === LiveSyncRole.CLIENT) {
            if (clientState.deviceNameSent && channel?.readyState === "open") {
                dependencies.sendClientDeviceName(channel, true);
            }
            return;
        }
        if (dependencies.getRole() === LiveSyncRole.HOST) {
            hostState.peerNamesAnnounced.forEach((session) => {
                const hostChannel = hostState.channels.get(session);
                if (hostChannel) dependencies.sendHostDeviceName(session, hostChannel);
            });
        }
    }

    function liveIndicatorClicked(): void {
        const role = dependencies.getRole();
        if (role === LiveSyncRole.HOST) {
            dependencies.showHostPeers();
        } else if (role === LiveSyncRole.CLIENT) {
            const { clientState } = dependencies;
            const hostDeviceId = clientState.hostSyncState?.deviceId || clientState.hostDeviceId;
            dependencies.showClientNotice(
                hostDeviceId
                    ? `Connected to ${dependencies.describeHost(hostDeviceId, clientState.hostDeviceName)}.`
                    : "This device is connected to its live-sync host.",
            );
        }
    }

    return {
        host,
        join,
        pairingMethodChanged,
        deviceNameChanged,
        liveIndicatorClicked,
    };
}
