import {
    isValidServerInviteSecret,
    parsePairingCode,
    serverInviteLifetimeMs,
    serverSignalProtocolVersion,
    type ServerToClientMessage,
} from "#lib/serverMediatedProtocol";

export type RelaySocket = {
    readyState: number;
    send(message: string): unknown;
    close(code?: number, reason?: string): unknown;
};

type GuestStatus = "joined" | "offered" | "answered";

type GuestConnection = {
    id: string;
    socket: RelaySocket;
    sourceKey: string;
    status: GuestStatus;
};

type FailedAttemptWindow = {
    startedAt: number;
    attempts: number;
};

export class ServerProtocolError extends Error {
    constructor(message: string, readonly closeCode: number = 4400) {
        super(message);
        this.name = "ServerProtocolError";
    }
}

export type RelaySessionOptions = {
    discoverySha: string;
    expiresAt: number;
    maxGuests?: number;
    maxUnauthenticatedGuests?: number;
    now?: () => number;
};

export class ServerMediatedRelaySession {
    private readonly now: () => number;
    private readonly maxGuests: number;
    private readonly maxUnauthenticatedGuests: number;
    private readonly hostTickets = new Map<string, number>();
    private readonly pendingGuests = new Map<RelaySocket, { sourceKey: string }>();
    private readonly guests = new Map<string, GuestConnection>();
    private readonly attemptsBySource = new Map<string, FailedAttemptWindow>();
    private readonly inviteKeyPromise: Promise<CryptoKey>;
    private inviteVerifier: ArrayBuffer | null = null;
    private hostSocket: RelaySocket | null = null;
    private failedInviteAttempts = 0;
    private inviteLockedUntil = 0;
    private isClosed = false;

    constructor(readonly options: RelaySessionOptions) {
        this.now = options.now || Date.now;
        this.maxGuests = options.maxGuests ?? 8;
        this.maxUnauthenticatedGuests = options.maxUnauthenticatedGuests ?? 16;
        this.inviteKeyPromise = crypto.subtle.generateKey(
            { name: "HMAC", hash: "SHA-256", length: 256 },
            false,
            ["sign", "verify"],
        );
    }

    issueHostTicket(): { ticket: string; expiresAt: number } {
        this.ensureAvailable();
        if (this.hostSocket) throw new ServerProtocolError("The host control connection is already active.", 4409);
        this.hostTickets.clear();
        const ticket = randomToken();
        const expiresAt = this.now() + 30_000;
        this.hostTickets.set(ticket, expiresAt);
        return { ticket, expiresAt };
    }

    authenticateHost(socket: RelaySocket, ticket: string): void {
        this.ensureAvailable();
        const expiresAt = this.hostTickets.get(ticket);
        if (!expiresAt || expiresAt <= this.now() || this.hostSocket) {
            this.hostTickets.delete(ticket);
            throw new ServerProtocolError("The host-control ticket is invalid or expired.", 4401);
        }
        this.hostTickets.delete(ticket);
        this.hostSocket = socket;
        this.send(socket, {
            v: serverSignalProtocolVersion,
            type: "host-ready",
            discoverySha: this.options.discoverySha,
            expiresAt: new Date(this.options.expiresAt).toISOString(),
        });
    }

    async registerInvite(socket: RelaySocket, secret: string): Promise<void> {
        this.ensureHost(socket);
        if (!isValidServerInviteSecret(secret)) {
            throw new ServerProtocolError("The host registered an invalid invite.");
        }
        const key = await this.inviteKeyPromise;
        this.inviteVerifier = await crypto.subtle.sign(
            "HMAC",
            key,
            new TextEncoder().encode(secret),
        );
        this.failedInviteAttempts = 0;
        this.inviteLockedUntil = 0;
        this.send(socket, {
            v: serverSignalProtocolVersion,
            type: "invite-registered",
            expiresAt: new Date(this.options.expiresAt).toISOString(),
        });
    }

    openGuest(socket: RelaySocket, sourceKey: string): void {
        this.ensureAvailable();
        if (!this.hostSocket || !this.inviteVerifier) {
            throw new ServerProtocolError("The host is not ready to accept guests.", 4403);
        }
        if (this.guests.size >= this.maxGuests
            || this.pendingGuests.size >= this.maxUnauthenticatedGuests) {
            throw new ServerProtocolError("This live-sync session is full.", 4429);
        }
        this.pendingGuests.set(socket, { sourceKey });
    }

    async authenticateGuest(socket: RelaySocket, code: string): Promise<string> {
        this.ensureAvailable();
        const pending = this.pendingGuests.get(socket);
        const inviteVerifier = this.inviteVerifier;
        if (!pending || !inviteVerifier) {
            throw new ServerProtocolError("The guest connection is not awaiting authentication.", 4401);
        }
        this.checkSourceLimit(pending.sourceKey);
        if (this.inviteLockedUntil > this.now()) {
            throw new ServerProtocolError("The invite is temporarily locked. Try again later.", 4429);
        }
        let parsedCode: ReturnType<typeof parsePairingCode> | null = null;
        try {
            parsedCode = parsePairingCode(code);
        } catch {
            this.recordFailedInviteAttempt();
            throw new ServerProtocolError("The pairing code is invalid or expired.", 4401);
        }
        const key = await this.inviteKeyPromise;
        if (this.pendingGuests.get(socket) !== pending || this.inviteVerifier !== inviteVerifier) {
            throw new ServerProtocolError("The guest connection is no longer awaiting authentication.", 4401);
        }
        const correctLocator = parsedCode.locator === this.options.discoverySha.slice(0, 2).toUpperCase();
        const validSecret = await crypto.subtle.verify(
            "HMAC",
            key,
            inviteVerifier,
            new TextEncoder().encode(parsedCode.secret),
        );
        if (this.pendingGuests.get(socket) !== pending || this.inviteVerifier !== inviteVerifier) {
            throw new ServerProtocolError("The guest connection is no longer awaiting authentication.", 4401);
        }
        if (!correctLocator || !validSecret) {
            this.recordFailedInviteAttempt();
            throw new ServerProtocolError("The pairing code is invalid or expired.", 4401);
        }
        if (!this.hostSocket) throw new ServerProtocolError("The host is no longer connected.", 4403);
        const guestId = crypto.randomUUID();
        this.pendingGuests.delete(socket);
        const guest: GuestConnection = {
            id: guestId,
            socket,
            sourceKey: pending.sourceKey,
            status: "joined",
        };
        this.guests.set(guestId, guest);
        try {
            this.send(socket, {
                v: serverSignalProtocolVersion,
                type: "authenticated",
                guestId,
            });
            this.send(this.hostSocket, {
                v: serverSignalProtocolVersion,
                type: "guest-joined",
                guestId,
            });
        } catch (error) {
            this.guests.delete(guestId);
            socket.close(1011, "Signalling delivery failed");
            throw error;
        }
        return guestId;
    }

    relayOffer(host: RelaySocket, guestId: string, signal: string): void {
        this.ensureHost(host);
        const guest = this.guests.get(guestId);
        if (!guest || guest.status !== "joined") {
            throw new ServerProtocolError("The guest is no longer waiting for an offer.", 4404);
        }
        guest.status = "offered";
        this.send(guest.socket, {
            v: serverSignalProtocolVersion,
            type: "offer",
            signal,
        });
    }

    relayAnswer(guestSocket: RelaySocket, guestId: string, signal: string): void {
        const guest = this.guests.get(guestId);
        if (!guest || guest.socket !== guestSocket || guest.status !== "offered") {
            throw new ServerProtocolError("The answer does not match an active offer.", 4404);
        }
        if (!this.hostSocket) throw new ServerProtocolError("The host is no longer connected.", 4403);
        guest.status = "answered";
        this.send(this.hostSocket, {
            v: serverSignalProtocolVersion,
            type: "answer",
            guestId,
            signal,
        });
    }

    markPeerConnected(host: RelaySocket, guestId: string): void {
        this.ensureHost(host);
        const guest = this.guests.get(guestId);
        if (!guest || guest.status !== "answered") {
            throw new ServerProtocolError("The guest has not answered an active offer.", 4404);
        }
        this.send(guest.socket, { v: serverSignalProtocolVersion, type: "connected" });
        this.guests.delete(guestId);
        guest.socket.close(1000, "WebRTC connected");
    }

    abortGuest(socket: RelaySocket, guestId: string): void {
        const guest = this.guests.get(guestId);
        if (!guest || guest.socket !== socket) {
            throw new ServerProtocolError("The guest is no longer active.", 4404);
        }
        this.removeGuest(guestId, true);
    }

    cancelGuest(host: RelaySocket, guestId: string): void {
        this.ensureHost(host);
        if (!this.guests.has(guestId)) return;
        this.removeGuest(guestId, true);
    }

    closeGuestSocket(socket: RelaySocket): void {
        this.pendingGuests.delete(socket);
        const guest = [...this.guests.values()].find((candidate) => candidate.socket === socket);
        if (guest) this.removeGuest(guest.id, true);
    }

    closeHostSocket(socket: RelaySocket): void {
        if (this.hostSocket !== socket) return;
        this.hostSocket = null;
        this.hostTickets.clear();
        this.inviteVerifier = null;
        this.pendingGuests.forEach((_, guestSocket) => guestSocket.close(1001, "Host disconnected"));
        this.pendingGuests.clear();
        for (const guest of this.guests.values()) {
            this.sendError(guest.socket, "The host disconnected. Reconnect to start a new pairing.");
            guest.socket.close(1001, "Host disconnected");
        }
        this.guests.clear();
    }

    close(): void {
        if (this.isClosed) return;
        this.isClosed = true;
        this.hostTickets.clear();
        this.pendingGuests.forEach((_, socket) => socket.close(1001, "Server shutting down"));
        this.pendingGuests.clear();
        this.guests.forEach((guest) => guest.socket.close(1001, "Server shutting down"));
        this.guests.clear();
        this.hostSocket?.close(1001, "Server shutting down");
        this.hostSocket = null;
        this.inviteVerifier = null;
    }

    private removeGuest(guestId: string, notifyHost: boolean): void {
        const guest = this.guests.get(guestId);
        if (!guest) return;
        this.guests.delete(guestId);
        guest.socket.close(1000, "Pairing ended");
        if (notifyHost && this.hostSocket) {
            this.send(this.hostSocket, {
                v: serverSignalProtocolVersion,
                type: "guest-left",
                guestId,
            });
        }
    }

    private checkSourceLimit(sourceKey: string): void {
        const now = this.now();
        for (const [key, attemptWindow] of this.attemptsBySource) {
            if (now - attemptWindow.startedAt >= 60_000) this.attemptsBySource.delete(key);
        }
        let window = this.attemptsBySource.get(sourceKey);
        if (!window || now - window.startedAt >= 60_000) {
            window = { startedAt: now, attempts: 0 };
            this.attemptsBySource.set(sourceKey, window);
        }
        if (window.attempts >= 5) {
            throw new ServerProtocolError("Too many pairing attempts. Wait a minute and try again.", 4429);
        }
        window.attempts += 1;
    }

    private recordFailedInviteAttempt(): void {
        this.failedInviteAttempts += 1;
        if (this.failedInviteAttempts >= 100) {
            this.failedInviteAttempts = 0;
            this.inviteLockedUntil = this.now() + 5 * 60_000;
        }
    }

    private ensureAvailable(): void {
        if (this.isClosed || this.now() >= this.options.expiresAt) {
            throw new ServerProtocolError("This live-sync invite has expired.", 4403);
        }
    }

    private ensureHost(socket: RelaySocket): void {
        this.ensureAvailable();
        if (this.hostSocket !== socket) throw new ServerProtocolError("Host authentication is required.", 4401);
    }

    private send(socket: RelaySocket, message: ServerToClientMessage): void {
        if (socket.readyState !== 1) throw new ServerProtocolError("The signalling connection is closed.", 4403);
        socket.send(JSON.stringify(message));
    }

    private sendError(socket: RelaySocket, message: string): void {
        if (socket.readyState !== 1) return;
        socket.send(JSON.stringify({ v: serverSignalProtocolVersion, type: "error", message }));
    }
}

function randomToken(): string {
    return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64Url(bytes: Uint8Array): string {
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
