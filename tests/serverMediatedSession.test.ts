import { expect, test } from "bun:test";
import {
    formatPairingCode,
    ServerMediatedMessageType,
    serverInviteSecretLength,
} from "#lib/serverMediatedProtocol";
import { ServerMediatedRelaySession, ServerProtocolError, type RelaySocket } from "../server/session";

const discoverySha = "ab1234567890abcdef1234567890abcdef123456";
const validSecret = "0".repeat(serverInviteSecretLength);
const validCode = formatPairingCode(discoverySha, validSecret);
const wrongCode = formatPairingCode(discoverySha, "1".repeat(serverInviteSecretLength));

class FakeRelaySocket implements RelaySocket {
    readyState = 1;
    readonly messages: Record<string, unknown>[] = [];
    closeCode: number | undefined;

    send(message: string): void {
        this.messages.push(JSON.parse(message) as Record<string, unknown>);
    }

    close(code?: number): void {
        this.closeCode = code;
        this.readyState = 3;
    }
}

test("relay authenticates a guest before routing WebRTC signalling", async () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const session = new ServerMediatedRelaySession({
        discoverySha,
        expiresAt: now + 60_000,
        now: () => now,
    });
    const host = new FakeRelaySocket();
    const guest = new FakeRelaySocket();
    const claim = session.issueHostTicket();
    session.authenticateHost(host, claim.ticket);
    await session.registerInvite(host, validSecret);
    session.openGuest(guest, "guest-ip");
    const guestId = await session.authenticateGuest(guest, validCode.toLowerCase());

    session.relayOffer(host, guestId, "offer");
    session.relayAnswer(guest, guestId, "answer");
    session.markPeerConnected(host, guestId);

    expect(guest.messages.map((message) => message.type)).toEqual([
        ServerMediatedMessageType.Authenticated,
        ServerMediatedMessageType.Offer,
        ServerMediatedMessageType.Connected,
    ]);
    expect(host.messages.map((message) => message.type)).toEqual([
        ServerMediatedMessageType.HostReady,
        ServerMediatedMessageType.InviteRegistered,
        ServerMediatedMessageType.GuestJoined,
        ServerMediatedMessageType.Answer,
    ]);
    expect(guest.readyState).toBe(3);
});

test("invalid pairing attempts are throttled and expired sessions reject host claims", async () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const session = new ServerMediatedRelaySession({
        discoverySha,
        expiresAt: now + 60_000,
        now: () => now,
    });
    const host = new FakeRelaySocket();
    session.authenticateHost(host, session.issueHostTicket().ticket);
    await session.registerInvite(host, validSecret);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const guest = new FakeRelaySocket();
        session.openGuest(guest, "guest-ip");
        await expect(session.authenticateGuest(guest, wrongCode)).rejects.toBeInstanceOf(ServerProtocolError);
    }
    const throttledGuest = new FakeRelaySocket();
    session.openGuest(throttledGuest, "guest-ip");
    await expect(session.authenticateGuest(throttledGuest, wrongCode))
        .rejects.toThrow("Too many pairing attempts. Wait a minute and try again.");

    const expired = new ServerMediatedRelaySession({
        discoverySha: "ab1234567890abcdef1234567890abcdef123456",
        expiresAt: now,
        now: () => now,
    });
    expect(() => expired.issueHostTicket()).toThrow("This live-sync invite has expired.");
});

test("a guest socket cannot authenticate twice concurrently", async () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const session = new ServerMediatedRelaySession({
        discoverySha,
        expiresAt: now + 60_000,
        now: () => now,
    });
    const host = new FakeRelaySocket();
    const guest = new FakeRelaySocket();
    session.authenticateHost(host, session.issueHostTicket().ticket);
    await session.registerInvite(host, validSecret);
    session.openGuest(guest, "guest-ip");

    const results = await Promise.allSettled([
        session.authenticateGuest(guest, validCode),
        session.authenticateGuest(guest, validCode),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(host.messages.filter((message) => message.type === ServerMediatedMessageType.GuestJoined)).toHaveLength(1);
});
