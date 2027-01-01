export const LiveSyncRole = {
    HOST: "host",
    CLIENT: "client",
} as const;

export type LiveSyncRole = typeof LiveSyncRole[keyof typeof LiveSyncRole];

export type PersistedHostPeer = {
    deviceId: string;
    deviceName?: string;
    forcedPermissive: boolean;
};

export type PersistedLiveSession = {
    v: 1;
    role: LiveSyncRole | null;
    hostDeviceId: string | null;
    peers: PersistedHostPeer[];
};

const liveSessionStorageKey = "vex-live-sync-session-v1";

export function isPersistedLiveSession(value: unknown): value is PersistedLiveSession {
    if (!value || typeof value !== "object") return false;
    const stored = value as Partial<PersistedLiveSession>;
    return stored.v === 1
        && (stored.role === null || stored.role === LiveSyncRole.HOST || stored.role === LiveSyncRole.CLIENT)
        && (stored.hostDeviceId === null
            || (typeof stored.hostDeviceId === "string" && stored.hostDeviceId.length <= 128))
        && Array.isArray(stored.peers)
        && stored.peers.every((peer) =>
            Boolean(peer)
            && typeof peer.deviceId === "string"
            && peer.deviceId.length > 0
            && peer.deviceId.length <= 128
            && (peer.deviceName === undefined
                || (typeof peer.deviceName === "string" && peer.deviceName.length <= 40))
            && typeof peer.forcedPermissive === "boolean"
        );
}

function readPersistedLiveSession(
    showError: (message: string) => void,
): PersistedLiveSession | null {
    const raw = localStorage.getItem(liveSessionStorageKey);
    if (!raw) return null;
    try {
        const value: unknown = JSON.parse(raw);
        if (isPersistedLiveSession(value)) return value;
    } catch (sessionError) {
        localStorage.removeItem(liveSessionStorageKey);
        showError(
            `Saved live-sync session data could not be read: ${sessionError instanceof Error ? sessionError.message : String(sessionError)
            }`,
        );
        return null;
    }
    localStorage.removeItem(liveSessionStorageKey);
    showError("Saved live-sync session data was invalid and has been cleared.");
    return null;
}

export class BrowserLiveSessionStore {
    readonly session: PersistedLiveSession | null;
    readonly peers: Map<string, PersistedHostPeer>;

    constructor(showError: (message: string) => void) {
        this.session = readPersistedLiveSession(showError);
        this.peers = new Map(
            (this.session?.peers || []).map((peer) => [
                peer.deviceId,
                {
                    deviceId: peer.deviceId,
                    ...(peer.deviceName ? { deviceName: peer.deviceName } : {}),
                    forcedPermissive: peer.forcedPermissive,
                },
            ]),
        );
    }

    rememberPeer(deviceId: string, deviceName?: string): PersistedHostPeer {
        const existing = this.peers.get(deviceId);
        const peer = existing || { deviceId, forcedPermissive: false };
        if (deviceName !== undefined) peer.deviceName = deviceName;
        this.peers.set(deviceId, peer);
        return peer;
    }

    persist(role: LiveSyncRole | null, hostDeviceId: string | null): void {
        localStorage.setItem(liveSessionStorageKey, JSON.stringify({
            v: 1,
            role,
            hostDeviceId,
            peers: [...this.peers.values()],
        } satisfies PersistedLiveSession));
    }

    clear(): void {
        this.peers.clear();
        localStorage.removeItem(liveSessionStorageKey);
    }
}
