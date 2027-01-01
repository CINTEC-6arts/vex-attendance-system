import { LiveSyncRole } from "#src/sync/live/shared/sessionStore";
import type { LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";

export type LivePeerConnectionDependencies = {
    getRole(): LiveSyncRoleType | null;
    getClientDeviceCount(): number;
    getCurrentClientChannel(): RTCDataChannel | null;
    isIntentionallyClosed(channel: RTCDataChannel): boolean;
    getOpenHostChannelCount(): number;
    broadcastDeviceCount(force?: boolean): void;
    setStatus(message: string, connected?: boolean): void;
    setIndicator(active: boolean, detail: string, deviceCount?: number): void;
    showNotice(message: string): void;
    startKeepAlive(): void;
    stopKeepAlive(): void;
};

export function createLivePeerConnectionHandler(dependencies: LivePeerConnectionDependencies) {
    function handle(peer: RTCPeerConnection): void {
        const role = dependencies.getRole();
        if (peer.connectionState === "connected") {
            const message = role === LiveSyncRole.HOST ? "Live host connected" : "Connected to live host";
            dependencies.setStatus(message, true);
            if (role === LiveSyncRole.HOST) {
                dependencies.broadcastDeviceCount(true);
            } else {
                const count = dependencies.getClientDeviceCount() || 1;
                dependencies.setIndicator(true, `${count} device${count === 1 ? "" : "s"} connected`, count);
            }
            dependencies.showNotice(message);
            dependencies.startKeepAlive();
        } else if (peer.connectionState === "disconnected"
            || peer.connectionState === "failed"
            || peer.connectionState === "closed") {
            if (role === LiveSyncRole.HOST) {
                dependencies.broadcastDeviceCount(true);
                if (!dependencies.getOpenHostChannelCount()) dependencies.stopKeepAlive();
            } else {
                dependencies.setStatus("Live sync disconnected");
                dependencies.setIndicator(false, "Live sync inactive");
                dependencies.stopKeepAlive();
            }
            if (role === LiveSyncRole.CLIENT
                && (peer.connectionState === "failed" || peer.connectionState === "closed")) {
                const channel = dependencies.getCurrentClientChannel();
                if (channel && !dependencies.isIntentionallyClosed(channel)
                    && channel.readyState !== "closed") channel.close();
            }
        }
    }

    return { handle };
}
