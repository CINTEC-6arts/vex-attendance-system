import {
    formatPairingCode,
    generateInviteSecret,
    parsePairingCode,
    parseServerMediatedMessage,
    ServerMediatedMessageType,
    serverHostOrigin,
    type ServerToClientMessage,
} from "#lib/serverMediatedProtocol";
import { resolveServerDiscoveryRecord, createServerWebSocketUrl } from "#src/sync/live/serverDiscovery";

type HostClaim = {
    ticket: string;
    discoverySha: string;
};

type HostOffer = {
    sessionId: string;
    signal: string;
};

export type ServerMediatedPairingDependencies = {
    getPendingHostOffer(): HostOffer | null;
    createHostOffer(): Promise<void>;
    acceptHostAnswer(signal: string): Promise<void>;
    joinHostOffer(signal: string): Promise<void>;
    cancelHostOffer(sessionId: string): void;
    setPairingCode(code: string): void;
    setStatus(message: string): void;
    showError(message: string): void;
    fetcher?: typeof fetch;
    createWebSocket?(url: string): WebSocket;
};

export function createServerMediatedPairing(dependencies: ServerMediatedPairingDependencies) {
    const fetcher = dependencies.fetcher || fetch;
    const createWebSocket = dependencies.createWebSocket || ((url: string) => new WebSocket(url));
    let hostConnection: ServerSignalSocket | null = null;
    let guestConnection: ServerSignalSocket | null = null;
    let guestId: string | null = null;
    let hostActive = false;
    let isCreatingHostOffer = false;
    let currentGuestId: string | null = null;
    let currentOfferSessionId: string | null = null;
    let cachedHostOffer: HostOffer | null = null;
    const queuedGuestIds: string[] = [];
    const guestBySession = new Map<string, string>();
    let negotiationTimer: ReturnType<typeof setTimeout> | null = null;

    async function startHost(): Promise<string> {
        if (hostConnection) throw new Error("Server-mediated live sync is already active on this device.");
        dependencies.setStatus("Connecting to the local signalling server...");
        const claim = await claimHost();
        const connection = await openSignalSocket(createWebSocket, createLocalHostWebSocketUrl());
        try {
            connection.send({
                type: ServerMediatedMessageType.HostAuth,
                ticket: claim.ticket,
            });
            const ready = await connection.waitFor((message) => message.type === ServerMediatedMessageType.HostReady);
            if (ready.type !== ServerMediatedMessageType.HostReady || ready.discoverySha !== claim.discoverySha) {
                throw new Error("The local server returned a different discovery session.");
            }
            hostConnection = connection;
            hostActive = true;
            connection.listen(handleHostMessageSafely);
            connection.listenClosed(() => handleHostConnectionClosed(connection));

            const secret = generateInviteSecret();
            const code = formatPairingCode(claim.discoverySha, secret);
            connection.send({
                type: ServerMediatedMessageType.RegisterInvite,
                secret,
            });
            const registered = await connection.waitFor((message) => message.type === ServerMediatedMessageType.InviteRegistered);
            if (registered.type !== ServerMediatedMessageType.InviteRegistered) {
                throw new Error("The local server did not register the invite.");
            }
            dependencies.setPairingCode(code);
            dependencies.setStatus("Server-mediated live sync is ready. Share the pairing code with guests.");
            await createNextHostOffer();
            return code;
        } catch (error) {
            connection.close();
            hostConnection = null;
            hostActive = false;
            dependencies.setPairingCode("");
            throw error;
        }
    }

    async function join(rawCode: string): Promise<void> {
        if (guestConnection) throw new Error("Server-mediated live sync is already active on this device.");
        const code = parsePairingCode(rawCode).normalized;
        dependencies.setStatus("Looking up the server pairing code...");
        const discovery = await resolveServerDiscoveryRecord(code, fetcher);
        const connection = await openSignalSocket(createWebSocket, createServerWebSocketUrl(discovery.record));
        guestConnection = connection;
        connection.listen((message) => {
            void handleGuestMessage(message).catch(reportError);
        });
        connection.listenClosed(() => handleGuestConnectionClosed(connection));
        try {
            connection.send({
                type: ServerMediatedMessageType.GuestAuth,
                code: discovery.code,
            });
            const authenticated = await connection.waitFor((message) => message.type === ServerMediatedMessageType.Authenticated);
            if (authenticated.type !== ServerMediatedMessageType.Authenticated) {
                throw new Error("The signalling server did not authenticate this guest.");
            }
            guestId = authenticated.guestId;
            dependencies.setStatus("Authenticated. Waiting for the host's WebRTC offer...");
        } catch (error) {
            connection.close();
            if (guestConnection === connection) guestConnection = null;
            guestId = null;
            throw error;
        }
    }

    function sendGuestAnswer(signal: string): void {
        if (!guestConnection || !guestId) throw new Error("The server pairing connection is not ready.");
        guestConnection.send({
            type: ServerMediatedMessageType.Answer,
            guestId,
            signal,
        });
        dependencies.setStatus("WebRTC answer sent. Establishing the live connection...");
    }

    async function createNextHostOffer(): Promise<void> {
        if (!hostActive || isCreatingHostOffer || currentGuestId) return;
        if (!queuedGuestIds.length) return;
        isCreatingHostOffer = true;
        try {
            if (!cachedHostOffer) await dependencies.createHostOffer();
            await sendCachedOfferToNextGuest();
        } catch (error) {
            const failedGuest = queuedGuestIds.shift();
            if (failedGuest && hostConnection) {
                hostConnection.send({
                    type: ServerMediatedMessageType.CancelGuest,
                    guestId: failedGuest,
                });
            }
            reportError(error);
        } finally {
            isCreatingHostOffer = false;
        }
    }

    async function sendCachedOfferToNextGuest(): Promise<void> {
        if (!hostConnection || !hostActive || currentGuestId || !queuedGuestIds.length) return;
        const offer = cachedHostOffer || dependencies.getPendingHostOffer();
        if (!offer) return;
        const nextGuestId = queuedGuestIds.shift();
        if (!nextGuestId) return;
        currentGuestId = nextGuestId;
        currentOfferSessionId = offer.sessionId;
        cachedHostOffer = null;
        guestBySession.set(offer.sessionId, nextGuestId);
        try {
            hostConnection.send({
                type: ServerMediatedMessageType.Offer,
                guestId: nextGuestId,
                signal: offer.signal,
            });
            negotiationTimer = setTimeout(() => {
                void failCurrentHostOffer("The guest did not connect before the pairing timed out.");
            }, 90_000);
            dependencies.setStatus("WebRTC offer sent. Waiting for the guest to connect...");
        } catch (error) {
            guestBySession.delete(offer.sessionId);
            currentGuestId = null;
            currentOfferSessionId = null;
            queuedGuestIds.unshift(nextGuestId);
            throw error;
        }
    }

    async function handleHostMessage(message: ServerToClientMessage): Promise<void> {
        if (message.type === ServerMediatedMessageType.GuestJoined) {
            if (!queuedGuestIds.includes(message.guestId) && currentGuestId !== message.guestId) {
                queuedGuestIds.push(message.guestId);
            }
            if (cachedHostOffer || dependencies.getPendingHostOffer()) {
                await sendCachedOfferToNextGuest();
            } else {
                await createNextHostOffer();
            }
            return;
        }
        if (message.type === ServerMediatedMessageType.Answer) {
            if (message.guestId !== currentGuestId || !currentOfferSessionId) return;
            clearNegotiationTimer();
            try {
                await dependencies.acceptHostAnswer(message.signal);
                dependencies.setStatus("Guest answer received. Establishing the live connection...");
            } catch (error) {
                await failCurrentHostOffer(
                    error instanceof Error ? error.message : "The guest answer could not be applied.",
                );
            }
            return;
        }
        if (message.type === ServerMediatedMessageType.GuestLeft) {
            const sessionId = guestBySession.get(message.guestId);
            if (!sessionId) return;
            guestBySession.delete(sessionId);
            if (currentGuestId === message.guestId) {
                clearNegotiationTimer();
                currentGuestId = null;
                currentOfferSessionId = null;
                cachedHostOffer = null;
                dependencies.cancelHostOffer(sessionId);
                dependencies.setStatus("A guest left before connecting. Waiting for another guest...");
                await createNextHostOffer();
            }
            return;
        }
        if (message.type === ServerMediatedMessageType.Error) reportError(new Error(message.message));
    }

    async function handleGuestMessage(message: ServerToClientMessage): Promise<void> {
        if (message.type === ServerMediatedMessageType.Offer) {
            if (!guestId) throw new Error("The host sent an offer before guest authentication completed.");
            dependencies.setStatus("Host offer received. Establishing WebRTC...");
            try {
                await dependencies.joinHostOffer(message.signal);
            } catch (error) {
                guestConnection?.send({
                    type: ServerMediatedMessageType.Abort,
                    guestId,
                });
                throw error;
            }
            return;
        }
        if (message.type === ServerMediatedMessageType.Connected) {
            dependencies.setStatus("Connected to the host. Live sync is active.");
            guestConnection?.close();
            guestConnection = null;
            guestId = null;
            return;
        }
        if (message.type === ServerMediatedMessageType.Error) throw new Error(message.message);
    }

    async function onHostChannelOpened(sessionId: string): Promise<void> {
        const connectedGuestId = guestBySession.get(sessionId);
        if (!connectedGuestId) return;
        clearNegotiationTimer();
        guestBySession.delete(sessionId);
        currentGuestId = null;
        currentOfferSessionId = null;
        cachedHostOffer = null;
        if (hostConnection) {
            hostConnection.send({
                type: ServerMediatedMessageType.PeerConnected,
                guestId: connectedGuestId,
            });
        }
        dependencies.setStatus("Guest connected. Waiting for additional guests...");
        await createNextHostOffer();
    }

    function onHostChannelClosed(sessionId: string): void {
        const closedGuestId = guestBySession.get(sessionId);
        if (!closedGuestId || currentGuestId !== closedGuestId) return;
        void failCurrentHostOffer("The WebRTC connection closed before pairing completed.");
    }

    async function failCurrentHostOffer(message: string): Promise<void> {
        clearNegotiationTimer();
        const sessionId = currentOfferSessionId;
        const failedGuestId = currentGuestId;
        if (sessionId) {
            guestBySession.delete(sessionId);
            dependencies.cancelHostOffer(sessionId);
        }
        currentGuestId = null;
        currentOfferSessionId = null;
        cachedHostOffer = null;
        if (failedGuestId && hostConnection) {
            try {
                hostConnection.send({
                    type: ServerMediatedMessageType.CancelGuest,
                    guestId: failedGuestId,
                });
            } catch {
                // The connection may already be closed; the server expires this guest independently.
            }
        }
        dependencies.setStatus(message);
        if (queuedGuestIds.length) await createNextHostOffer();
    }

    function stop(): void {
        clearNegotiationTimer();
        hostActive = false;
        hostConnection?.close();
        guestConnection?.close();
        hostConnection = null;
        guestConnection = null;
        guestId = null;
        currentGuestId = null;
        currentOfferSessionId = null;
        cachedHostOffer = null;
        queuedGuestIds.length = 0;
        guestBySession.clear();
        dependencies.setPairingCode("");
    }

    function reportError(error: unknown): void {
        const message = error instanceof Error ? error.message : String(error);
        dependencies.setStatus(message);
        dependencies.showError(message);
    }

    function handleHostMessageSafely(message: ServerToClientMessage): void {
        void handleHostMessage(message).catch(reportError);
    }

    function clearNegotiationTimer(): void {
        if (negotiationTimer) clearTimeout(negotiationTimer);
        negotiationTimer = null;
    }

    async function claimHost(): Promise<HostClaim> {
        if (window.location.protocol !== "http:"
            || window.location.hostname !== "127.0.0.1") {
            throw new Error("On the host, open the app at its local server address before choosing Host.");
        }
        const response = await fetcher(new URL("/api/host/claim", serverHostOrigin), {
            method: "POST",
            cache: "no-store",
        });
        if (!response.ok) {
            const detail = await response.json().catch(() => null) as { error?: unknown } | null;
            throw new Error(typeof detail?.error === "string"
                ? detail.error
                : `The local signalling server is unavailable (${response.status}).`);
        }
        const value: unknown = await response.json();
        if (!isHostClaim(value)) throw new Error("The local server returned an invalid host claim.");
        return value;
    }

    function handleHostConnectionClosed(connection: ServerSignalSocket): void {
        if (hostConnection !== connection) return;
        hostConnection = null;
        hostActive = false;
        const failedSessionId = currentOfferSessionId;
        if (failedSessionId) guestBySession.delete(failedSessionId);
        currentGuestId = null;
        currentOfferSessionId = null;
        if (failedSessionId) dependencies.cancelHostOffer(failedSessionId);
        cachedHostOffer = null;
        queuedGuestIds.length = 0;
        guestBySession.clear();
        clearNegotiationTimer();
        dependencies.setPairingCode("");
        dependencies.setStatus("The local signalling connection closed. Restart server-mediated sync to admit guests.");
    }

    function handleGuestConnectionClosed(connection: ServerSignalSocket): void {
        if (guestConnection !== connection) return;
        guestConnection = null;
        guestId = null;
        dependencies.setStatus("The server signalling connection closed.");
    }

    return {
        startHost,
        join,
        sendGuestAnswer,
        offerReady(signal: string): void {
            const sessionId = dependencies.getPendingHostOffer()?.sessionId;
            if (!sessionId) return;
            cachedHostOffer = { sessionId, signal };
            void sendCachedOfferToNextGuest().catch(reportError);
        },
        onHostChannelOpened,
        onHostChannelClosed,
        createNextHostOffer,
        stop,
        isHostActive: () => hostActive,
        isGuestActive: () => guestConnection !== null,
        closeHostConnection: handleHostConnectionClosed,
        closeGuestConnection: handleGuestConnectionClosed,
    };
}

async function openSignalSocket(
    createWebSocket: (url: string) => WebSocket,
    url: string,
): Promise<ServerSignalSocket> {
    const connection = new ServerSignalSocket(createWebSocket(url));
    try {
        await connection.waitUntilOpen();
        return connection;
    } catch (error) {
        connection.close();
        throw error;
    }
}

function createLocalHostWebSocketUrl(): string {
    const url = new URL("/ws/host", serverHostOrigin);
    url.protocol = "ws:";
    return url.toString();
}

function isHostClaim(value: unknown): value is HostClaim {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const claim = value as Partial<HostClaim>;
    return typeof claim.ticket === "string"
        && /^[A-Za-z0-9_-]{43}$/.test(claim.ticket)
        && typeof claim.discoverySha === "string"
        && /^[a-f0-9]{40}$/i.test(claim.discoverySha);
}

type MessageWaiter = {
    matches(message: ServerToClientMessage): boolean;
    resolve(message: ServerToClientMessage): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
};

class ServerSignalSocket {
    private readonly pending: ServerToClientMessage[] = [];
    private readonly waiters = new Set<MessageWaiter>();
    private readonly listeners = new Set<(message: ServerToClientMessage) => void>();
    private readonly closeListeners = new Set<() => void>();
    private closedError: Error | null = null;

    constructor(private readonly socket: WebSocket) {
        socket.addEventListener("message", (event) => {
            try {
                this.receive(parseServerMediatedMessage(String(event.data)));
            } catch (error) {
                const message = error instanceof Error ? error : new Error("Invalid signalling message.");
                this.failConnection(message, true);
            }
        });
        socket.addEventListener("close", () => {
            if (!this.closedError) {
                this.closedError = new Error("The signalling connection closed.");
                this.failAll(this.closedError);
            }
            this.closeListeners.forEach((listener) => listener());
        });
        socket.addEventListener("error", () => {
            this.failConnection(new Error("Could not connect to the signalling server."), true);
        });
    }

    waitUntilOpen(timeoutMs: number = 10_000): Promise<void> {
        if (this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                cleanup();
                reject(new Error("The signalling connection timed out."));
            }, timeoutMs);
            const onOpen = (): void => {
                cleanup();
                resolve();
            };
            const onClose = (): void => {
                cleanup();
                reject(this.closedError || new Error("The signalling connection closed."));
            };
            const cleanup = (): void => {
                clearTimeout(timeout);
                this.socket.removeEventListener("open", onOpen);
                this.socket.removeEventListener("close", onClose);
            };
            this.socket.addEventListener("open", onOpen);
            this.socket.addEventListener("close", onClose);
        });
    }

    waitFor(
        matches: (message: ServerToClientMessage) => boolean,
        timeoutMs: number = 10_000,
    ): Promise<ServerToClientMessage> {
        const index = this.pending.findIndex((message) => message.type === ServerMediatedMessageType.Error || matches(message));
        if (index >= 0) {
            const [message] = this.pending.splice(index, 1);
            return message.type === ServerMediatedMessageType.Error
                ? Promise.reject(new Error(message.message))
                : Promise.resolve(message);
        }
        if (this.closedError) return Promise.reject(this.closedError);
        return new Promise((resolve, reject) => {
            const waiter: MessageWaiter = {
                matches,
                resolve,
                reject,
                timer: setTimeout(() => {
                    this.waiters.delete(waiter);
                    reject(new Error("The signalling server did not respond in time."));
                }, timeoutMs),
            };
            this.waiters.add(waiter);
        });
    }

    listen(listener: (message: ServerToClientMessage) => void): void {
        this.listeners.add(listener);
        const queued = [...this.pending];
        this.pending.length = 0;
        queued.forEach(listener);
    }

    listenClosed(listener: () => void): void {
        this.closeListeners.add(listener);
    }

    send(message: object): void {
        if (this.socket.readyState !== WebSocket.OPEN) {
            throw new Error("The signalling connection is not open.");
        }
        this.socket.send(JSON.stringify(message));
    }

    close(): void {
        if (this.socket.readyState === WebSocket.CLOSED || this.socket.readyState === WebSocket.CLOSING) return;
        this.socket.close();
    }

    private receive(message: ServerToClientMessage): void {
        if (message.type === ServerMediatedMessageType.Error) {
            const error = new Error(message.message);
            this.closedError = error;
            this.failAll(error);
            this.listeners.forEach((listener) => listener(message));
            return;
        }
        const waiter = [...this.waiters].find((candidate) => candidate.matches(message));
        if (waiter) {
            clearTimeout(waiter.timer);
            this.waiters.delete(waiter);
            waiter.resolve(message);
            return;
        }
        if (this.listeners.size) this.listeners.forEach((listener) => listener(message));
        else this.pending.push(message);
    }

    private failAll(error: Error): void {
        this.waiters.forEach((waiter) => {
            clearTimeout(waiter.timer);
            waiter.reject(error);
        });
        this.waiters.clear();
    }

    private failConnection(error: Error, closeSocket: boolean): void {
        if (this.closedError) return;
        this.closedError = error;
        this.failAll(error);
        const message: ServerToClientMessage = {
            type: ServerMediatedMessageType.Error,
            message: error.message.slice(0, 256),
        };
        this.listeners.forEach((listener) => listener(message));
        if (closeSocket) this.socket.close(1002, "Invalid signalling connection");
    }
}
