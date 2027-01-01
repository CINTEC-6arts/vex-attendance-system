import { liveDeviceNamePrefix } from "#lib/liveSyncMessage";
import type { ClientLiveSyncState } from "#src/sync/live/client/state";
import type { HostLiveSyncState } from "#src/sync/live/host/state";
import type {
    BrowserLiveSessionStore,
    LiveSyncRole,
    PersistedHostPeer,
} from "#src/sync/live/shared/sessionStore";

export type LiveDeviceIdentityDependencies = {
    hostState: HostLiveSyncState;
    clientState: ClientLiveSyncState;
    sessionStore: Pick<BrowserLiveSessionStore, "persist" | "rememberPeer">;
    getRole(): LiveSyncRole | null;
    getDeviceName(): string;
    showError(error: unknown): void;
};

export function describeLivePeer(
    role: "Host" | "Client",
    deviceId: string | null | undefined,
    deviceName?: string | null,
): string {
    const identifier = deviceId ? deviceId.slice(-8) : "ID unavailable";
    return `${deviceName?.trim() || role} (${identifier})`;
}

export function createLiveDeviceIdentity(dependencies: LiveDeviceIdentityDependencies) {
    function persistSession(): void {
        dependencies.sessionStore.persist(
            dependencies.getRole(),
            dependencies.clientState.hostDeviceId,
        );
    }

    function rememberHostPeer(deviceId: string, deviceName?: string): PersistedHostPeer {
        const peer = dependencies.sessionStore.rememberPeer(deviceId, deviceName);
        persistSession();
        return peer;
    }

    function sendClientDeviceName(channel: RTCDataChannel, allowUpdate: boolean = false): void {
        const { clientState } = dependencies;
        if (channel !== clientState.channel || channel.readyState !== "open"
            || (clientState.deviceNameSent && !allowUpdate)) return;
        try {
            channel.send(liveDeviceNamePrefix + dependencies.getDeviceName());
            clientState.deviceNameSent = true;
        } catch (nameError) {
            dependencies.showError(nameError);
        }
    }

    function sendHostDeviceName(session: string, channel: RTCDataChannel): void {
        if (dependencies.hostState.channels.get(session) !== channel || channel.readyState !== "open") return;
        try {
            channel.send(liveDeviceNamePrefix + dependencies.getDeviceName());
        } catch (nameError) {
            dependencies.showError(nameError);
        }
    }

    return {
        persistSession,
        rememberHostPeer,
        sendClientDeviceName,
        sendHostDeviceName,
    };
}
