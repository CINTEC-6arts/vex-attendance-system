import { expect, test } from "bun:test";
import {
    createDiscoveryCommitMessage,
    pairingCodeAlphabet,
    ServerMediatedMessageType,
    serverHostOrigin,
    serverHostPort,
} from "#lib/serverMediatedProtocol";
import { createServerMediatedPairing } from "#src/sync/live/serverMediatedPairing";

const discoverySha = "ab1234567890abcdef1234567890abcdef123456";

class FakeWebSocket extends EventTarget {
    readyState: number = WebSocket.OPEN;
    readonly sent: Record<string, unknown>[] = [];

    send(raw: string): void {
        const message = JSON.parse(raw) as Record<string, unknown>;
        this.sent.push(message);
        queueMicrotask(() => {
            if (message.type === ServerMediatedMessageType.HostAuth) {
                this.emit({
                    type: ServerMediatedMessageType.HostReady,
                    discoverySha,
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                });
            } else if (message.type === ServerMediatedMessageType.RegisterInvite) {
                this.emit({
                    type: ServerMediatedMessageType.InviteRegistered,
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                });
            } else if (message.type === ServerMediatedMessageType.GuestAuth) {
                this.emit({
                    type: ServerMediatedMessageType.Authenticated,
                    guestId: crypto.randomUUID(),
                });
            }
        });
    }

    close(): void {
        if (this.readyState === WebSocket.CLOSED) return;
        this.readyState = WebSocket.CLOSED;
        queueMicrotask(() => this.dispatchEvent(new Event("close")));
    }

    emit(message: Record<string, unknown>): void {
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
    }
}

function createFetcher(requestedUrls: string[]): typeof fetch {
    return Object.assign(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes("/api/host/claim")) {
            return Response.json({
                ticket: "a".repeat(43),
                discoverySha,
            });
        }
        const now = new Date();
        return Response.json([{
            sha: discoverySha,
            commit: {
                message: createDiscoveryCommitMessage(
                    "https://sample.trycloudflare.com",
                    now,
                    new Date(now.getTime() + 30 * 60_000),
                ),
            },
        }]);
    }, { preconnect: fetch.preconnect });
}

function tick(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

test("published host and guest pair over their signalling sockets", async () => {
    const sockets: FakeWebSocket[] = [];
    const socketUrls: string[] = [];
    const requestedUrls: string[] = [];
    let pendingHostOffer: { sessionId: string; signal: string } | null = null;
    let pairing: ReturnType<typeof createServerMediatedPairing>;
    let acceptedAnswer = "";
    let receivedOffer = "";
    const createPairing = (): ReturnType<typeof createServerMediatedPairing> => createServerMediatedPairing({
        getPendingHostOffer: () => pendingHostOffer,
        createHostOffer: async () => {
            pendingHostOffer = { sessionId: crypto.randomUUID(), signal: "encoded-offer" };
            pairing.offerReady("encoded-offer");
        },
        acceptHostAnswer: async (signal) => { acceptedAnswer = signal; },
        joinHostOffer: async (signal) => {
            receivedOffer = signal;
            pairing.sendGuestAnswer("encoded-answer");
        },
        cancelHostOffer: () => {},
        setPairingCode: () => {},
        setStatus: () => {},
        showError: (message) => { throw new Error(message); },
        fetcher: createFetcher(requestedUrls),
        createWebSocket: (url) => {
            socketUrls.push(url);
            const socket = new FakeWebSocket();
            sockets.push(socket);
            return socket as unknown as WebSocket;
        },
    });

    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: {
            location: {
                protocol: "https:",
                hostname: "cintec-6arts.github.io",
                href: "https://cintec-6arts.github.io/vex-attendance-system/",
            },
        },
    });
    try {
        pairing = createPairing();
        const code = await pairing.startHost();
        const hostSocket = sockets[0];
        if (!hostSocket) throw new Error("Host signalling socket was not created.");
        expect(requestedUrls).toContain(new URL("/api/host/claim", serverHostOrigin).toString());
        expect(socketUrls[0]).toBe(`ws://127.0.0.1:${serverHostPort}/ws/host`);
        const guestId = crypto.randomUUID();
        hostSocket.emit({ type: ServerMediatedMessageType.GuestJoined, guestId });
        await tick();
        hostSocket.emit({ type: ServerMediatedMessageType.Answer, guestId, signal: "encoded-answer" });
        await tick();

        expect(code).toHaveLength(6);
        expect([...code].every((character) => pairingCodeAlphabet.includes(character))).toBe(true);
        expect(hostSocket.sent.some((message) => message.type === ServerMediatedMessageType.Offer
            && message.signal === "encoded-offer")).toBe(true);
        expect(acceptedAnswer).toBe("encoded-answer");
        pairing.stop();

        pairing = createPairing();
        await pairing.join(code);
        const guestSocket = sockets[1];
        if (!guestSocket) throw new Error("Guest signalling socket was not created.");
        guestSocket.emit({ type: ServerMediatedMessageType.Offer, signal: "encoded-offer" });
        await tick();

        expect(receivedOffer).toBe("encoded-offer");
        expect(guestSocket.sent.some((message) => message.type === ServerMediatedMessageType.Answer
            && message.signal === "encoded-answer")).toBe(true);
        pairing.stop();
    } finally {
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
    }
});
