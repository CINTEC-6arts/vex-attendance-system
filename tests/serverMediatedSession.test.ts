import { expect, test } from "bun:test";
import { ServerMediatedRelaySession, ServerProtocolError, type RelaySocket } from "../server/session";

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
        discoverySha: "ab1234567890abcdef1234567890abcdef123456",
        expiresAt: now + 60_000,
        now: () => now,
    });
    const host = new FakeRelaySocket();
    const guest = new FakeRelaySocket();
    const claim = session.issueHostTicket();
    session.authenticateHost(host, claim.ticket);
    await session.registerInvite(host, "A1B2C3");
    session.openGuest(guest, "guest-ip");
    const guestId = await session.authenticateGuest(guest, "aba1b2c3");

    session.relayOffer(host, guestId, "offer");
    session.relayAnswer(guest, guestId, "answer");
    session.markPeerConnected(host, guestId);

    expect(guest.messages.map((message) => message.type)).toEqual([
        "authenticated",
        "offer",
        "connected",
    ]);
    expect(host.messages.map((message) => message.type)).toEqual([
        "host-ready",
        "invite-registered",
        "guest-joined",
        "answer",
    ]);
    expect(guest.readyState).toBe(3);
});

test("invalid pairing attempts are throttled and expired sessions reject host claims", async () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const session = new ServerMediatedRelaySession({
        discoverySha: "ab1234567890abcdef1234567890abcdef123456",
        expiresAt: now + 60_000,
        now: () => now,
    });
    const host = new FakeRelaySocket();
    session.authenticateHost(host, session.issueHostTicket().ticket);
    await session.registerInvite(host, "A1B2C3");
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const guest = new FakeRelaySocket();
        session.openGuest(guest, "guest-ip");
        await expect(session.authenticateGuest(guest, "AB000000")).rejects.toBeInstanceOf(ServerProtocolError);
    }
    const throttledGuest = new FakeRelaySocket();
    session.openGuest(throttledGuest, "guest-ip");
    await expect(session.authenticateGuest(throttledGuest, "ABA1B2C3"))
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
        discoverySha: "ab1234567890abcdef1234567890abcdef123456",
        expiresAt: now + 60_000,
        now: () => now,
    });
    const host = new FakeRelaySocket();
    const guest = new FakeRelaySocket();
    session.authenticateHost(host, session.issueHostTicket().ticket);
    await session.registerInvite(host, "A1B2C3");
    session.openGuest(guest, "guest-ip");

    const results = await Promise.allSettled([
        session.authenticateGuest(guest, "ABA1B2C3"),
        session.authenticateGuest(guest, "ABA1B2C3"),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(host.messages.filter((message) => message.type === "guest-joined")).toHaveLength(1);
});
