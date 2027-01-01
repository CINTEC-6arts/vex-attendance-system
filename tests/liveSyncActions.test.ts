import { expect, test } from "bun:test";
import { ClientLiveSyncState } from "#src/sync/live/client/state";
import { HostLiveSyncState } from "#src/sync/live/host/state";
import { createLiveSyncActions } from "#src/sync/ui/liveSyncActions";
import { LiveSyncRole, type LiveSyncRole as LiveSyncRoleType } from "#src/sync/live/shared/sessionStore";

function createActions(overrides: Partial<Parameters<typeof createLiveSyncActions>[0]> = {}) {
    const hostState = new HostLiveSyncState();
    const clientState = new ClientLiveSyncState(null);
    const calls: string[] = [];
    let role: LiveSyncRoleType | null = null;
    let pairingMethod: "qr" | "manual" = "manual";
    const actions = createLiveSyncActions({
        hostState,
        clientState,
        getRole: () => role,
        setRole: (value) => { role = value; },
        getPairingMethod: () => pairingMethod,
        setPairingMethod: (value) => { pairingMethod = value; },
        persistSession: () => { calls.push("persist"); },
        createHostOffer: async () => { calls.push("host"); },
        applyPairingMethod: async () => { calls.push("pair"); },
        updatePairingPresentation: () => { calls.push("present"); },
        resetFailedJoin: () => { calls.push("reset"); },
        setStatus: (message) => { calls.push(`status:${message}`); },
        setMessage: (message) => { calls.push(`message:${message}`); },
        prepareJoinUi: () => { calls.push("prepare-join"); },
        setDeviceName: () => true,
        sendClientDeviceName: () => { calls.push("send-client-name"); },
        sendHostDeviceName: () => { calls.push("send-host-name"); },
        showHostPeers: () => { calls.push("show-host-peers"); },
        describeHost: (deviceId) => `Host (${deviceId})`,
        showClientNotice: (message) => { calls.push(`notice:${message}`); },
        showError: (message) => { calls.push(`error:${message}`); },
        ...overrides,
    });

    return { actions, calls, hostState, clientState, getRole: () => role };
}

test("manual join action selects client role and prepares the manual offer UI", async () => {
    const { actions, calls, getRole } = createActions();

    await actions.join();

    expect(getRole()).toBe(LiveSyncRole.CLIENT);
    expect(calls).toEqual([
        "persist",
        "prepare-join",
        "present",
        "status:Paste the host's WebRTC offer",
        "message:Paste the host's offer below.",
    ]);
});

test("QR join errors reset client role state and remain observable", async () => {
    const { actions, calls } = createActions({
        getPairingMethod: () => "qr",
        applyPairingMethod: async () => { throw new Error("camera unavailable"); },
    });

    await expect(actions.join()).rejects.toThrow("camera unavailable");
    expect(calls).toContain("reset");
});

test("host offer failures are surfaced to the user", async () => {
    const { actions, calls } = createActions({
        createHostOffer: async () => { throw new Error("offer failed"); },
    });

    await actions.host();

    expect(calls).toContain("status:Live sync could not start");
    expect(calls).toContain("error:offer failed");
});

test("live indicator action shows role-specific host or client information", () => {
    const host = createActions({ getRole: () => LiveSyncRole.HOST });
    host.actions.liveIndicatorClicked();
    expect(host.calls).toContain("show-host-peers");

    const client = createActions({ getRole: () => LiveSyncRole.CLIENT });
    client.clientState.hostDeviceId = "host-device";
    client.actions.liveIndicatorClicked();
    expect(client.calls).toContain("notice:Connected to Host (host-device).");
});
