import { resolve, relative, sep } from "path";
import { fileURLToPath } from "url";
import {
    parseGuestToServerMessage,
    parseHostToServerMessage,
    serverDiscoveryBranch,
    serverDiscoveryRepository,
    serverSignalProtocolVersion,
} from "#lib/serverMediatedProtocol";
import { getHostCorsHeaders, isAllowedHostRequest, readServerConfig } from "#server/config";
import { GitDiscoveryRepository } from "#server/discovery";
import {
    formatLocalTimestamp,
    log,
    styleError,
    styleHighlight,
    styleURL,
} from "#server/log";
import {
    ServerMediatedRelaySession,
    ServerProtocolError,
    type RelaySocket,
} from "#server/session";
import { startQuickTunnel, type QuickTunnel } from "#server/tunnel";

const maximumMessageBytes = 64 * 1024;
const authenticationTimeoutMs = 5_000;
const localOrigin = (port: number): string => `http://127.0.0.1:${port}`;

type HostSocketData = {
    authenticated: boolean;
    authenticationTimer: ReturnType<typeof setTimeout> | null;
};

type GuestSocketData = {
    authenticated: boolean;
    guestId: string | null;
    sourceKey: string;
    authenticationTimer: ReturnType<typeof setTimeout> | null;
};

log("Starting server-mediated WebRTC live sync.");
const config = readServerConfig();
const discovery = new GitDiscoveryRepository({
    repository: serverDiscoveryRepository,
    branch: serverDiscoveryBranch,
});
const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distRoot = resolve(projectRoot, "dist");
let relaySession: ServerMediatedRelaySession | null = null;
let tunnel: QuickTunnel | null = null;
let sessionExpiryTimer: ReturnType<typeof setTimeout> | null = null;
const guestConnectionAttempts = new Map<string, { startedAt: number; count: number }>();

log(`Host application will listen at ${styleURL(localOrigin(config.hostPort))}.`);
log(`Guest signalling will listen at ${styleURL(localOrigin(config.guestPort))}.`);
log(`Discovery target: ${styleHighlight(`${serverDiscoveryRepository}@${serverDiscoveryBranch}`)}.`);

const hostServer = Bun.serve<HostSocketData>({
    hostname: "127.0.0.1",
    port: config.hostPort,
    maxRequestBodySize: maximumMessageBytes,
    async fetch(request, server) {
        const url = new URL(request.url);
        if (url.pathname === "/api/host/claim") {
            const origin = request.headers.get("origin");
            const corsHeaders = getHostCorsHeaders(origin, config);
            const allowedRequest = isAllowedHostRequest(origin, request.headers.get("host"), config);
            if (request.method === "OPTIONS") {
                if (!allowedRequest) return new Response("Forbidden", { status: 403 });
                return new Response(null, {
                    status: 204,
                    headers: {
                        ...corsHeaders,
                        "Access-Control-Allow-Methods": "POST, OPTIONS",
                        "Access-Control-Allow-Headers": "Content-Type",
                    },
                });
            }
            if (request.method !== "POST") {
                return new Response("Method not allowed", { status: 405, headers: corsHeaders });
            }
            if (!allowedRequest) return new Response("Forbidden", { status: 403, headers: corsHeaders });
            if (!relaySession) {
                return new Response("The server is not ready yet.", { status: 503, headers: corsHeaders });
            }
            try {
                const claim = relaySession.issueHostTicket();
                return Response.json({
                    ticket: claim.ticket,
                    ticketExpiresAt: new Date(claim.expiresAt).toISOString(),
                    discoverySha: relaySession.options.discoverySha,
                    inviteExpiresAt: new Date(relaySession.options.expiresAt).toISOString(),
                }, { headers: { ...corsHeaders, "Cache-Control": "no-store" } });
            } catch (error) {
                return jsonError(error, corsHeaders);
            }
        }
        if (url.pathname === "/ws/host") {
            if (!isAllowedHostRequest(request.headers.get("origin"), request.headers.get("host"), config)) {
                return new Response("Forbidden", { status: 403 });
            }
            if (!relaySession) return new Response("The server is not ready yet.", { status: 503 });
            if (server.upgrade(request, {
                data: { authenticated: false, authenticationTimer: null },
            })) return undefined;
            return new Response("WebSocket upgrade failed.", { status: 400 });
        }
        if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws/")) {
            return new Response("Not found", { status: 404 });
        }
        return serveApplication(request);
    },
    websocket: {
        maxPayloadLength: maximumMessageBytes,
        idleTimeout: 90,
        open(socket) {
            socket.data.authenticationTimer = setTimeout(() => {
                if (!socket.data.authenticated) socket.close(4401, "Host authentication timed out");
            }, authenticationTimeoutMs);
        },
        async message(socket, input) {
            const raw = await readWebSocketMessage(input);
            if (raw === null) {
                socket.close(1009, "Signalling message too large");
                return;
            }
            try {
                const message = parseHostToServerMessage(raw);
                if (!socket.data.authenticated) {
                    if (message.type !== "host-auth" || !relaySession) {
                        throw new ServerProtocolError("Host authentication is required.", 4401);
                    }
                    relaySession.authenticateHost(socket, message.ticket);
                    socket.data.authenticated = true;
                    clearSocketTimer(socket.data);
                    return;
                }
                if (!relaySession) throw new ServerProtocolError("The server is shutting down.", 4403);
                switch (message.type) {
                    case "host-auth":
                        throw new ServerProtocolError("Host authentication has already completed.");
                    case "register-invite":
                        await relaySession.registerInvite(socket, message.secret);
                        return;
                    case "offer":
                        relaySession.relayOffer(socket, message.guestId, message.signal);
                        return;
                    case "peer-connected":
                        relaySession.markPeerConnected(socket, message.guestId);
                        return;
                    case "cancel-guest":
                        relaySession.cancelGuest(socket, message.guestId);
                        return;
                }
            } catch (error) {
                sendError(socket, error);
                socket.close(error instanceof ServerProtocolError ? error.closeCode : 4400, "Invalid host message");
            }
        },
        close(socket) {
            clearSocketTimer(socket.data);
            relaySession?.closeHostSocket(socket);
        },
    },
});

log(`Host application listener is running at ${styleURL(localOrigin(config.hostPort))}.`);

const guestServer = Bun.serve<GuestSocketData>({
    hostname: "127.0.0.1",
    port: config.guestPort,
    fetch(request, server) {
        const url = new URL(request.url);
        if (url.pathname === "/healthz" && request.method === "GET") {
            return new Response("ok", {
                status: 200,
                headers: { "Cache-Control": "no-store", "Content-Type": "text/plain" },
            });
        }
        if (url.pathname !== "/ws" || request.method !== "GET") {
            return new Response("Not found", { status: 404 });
        }
        const origin = request.headers.get("origin");
        if (!origin || !config.allowedGuestOrigins.has(origin)) {
            return new Response("Forbidden", { status: 403 });
        }
        const sourceKey = getSourceKey(request);
        if (!allowGuestConnection(sourceKey)) {
            return new Response("Too many connection attempts.", { status: 429 });
        }
        if (!relaySession) return new Response("The server is not ready yet.", { status: 503 });
        if (server.upgrade(request, {
            data: { authenticated: false, guestId: null, sourceKey, authenticationTimer: null },
        })) return undefined;
        return new Response("WebSocket upgrade failed.", { status: 400 });
    },
    websocket: {
        maxPayloadLength: maximumMessageBytes,
        idleTimeout: 90,
        open(socket) {
            try {
                if (!relaySession) throw new ServerProtocolError("The server is not ready.", 4403);
                relaySession.openGuest(socket, socket.data.sourceKey);
                socket.data.authenticationTimer = setTimeout(() => {
                    if (!socket.data.authenticated) socket.close(4401, "Guest authentication timed out");
                }, authenticationTimeoutMs);
            } catch (error) {
                sendError(socket, error);
                socket.close(error instanceof ServerProtocolError ? error.closeCode : 4403, "Guest rejected");
            }
        },
        async message(socket, input) {
            const raw = await readWebSocketMessage(input);
            if (raw === null) {
                socket.close(1009, "Signalling message too large");
                return;
            }
            try {
                const message = parseGuestToServerMessage(raw);
                if (!socket.data.authenticated) {
                    if (message.type !== "guest-auth" || !relaySession) {
                        throw new ServerProtocolError("Pairing-code authentication is required.", 4401);
                    }
                    socket.data.guestId = await relaySession.authenticateGuest(socket, message.code);
                    socket.data.authenticated = true;
                    clearSocketTimer(socket.data);
                    return;
                }
                if (!relaySession || !socket.data.guestId) {
                    throw new ServerProtocolError("The guest is no longer connected.", 4403);
                }
                switch (message.type) {
                    case "guest-auth":
                        throw new ServerProtocolError("Guest authentication has already completed.");
                    case "answer":
                        relaySession.relayAnswer(socket, message.guestId, message.signal);
                        return;
                    case "abort":
                        relaySession.abortGuest(socket, message.guestId);
                        return;
                }
            } catch (error) {
                sendError(socket, error);
                socket.close(error instanceof ServerProtocolError ? error.closeCode : 4400, "Invalid guest message");
            }
        },
        close(socket) {
            clearSocketTimer(socket.data);
            relaySession?.closeGuestSocket(socket);
        },
    },
});

log(`Guest signalling listener is running at ${styleURL(localOrigin(config.guestPort))}.`);
log("Local listeners are ready; the host-claim endpoint will become available after discovery publishing.");

async function serveApplication(request: Request): Promise<Response> {
    const requestUrl = new URL(request.url);
    let pathname: string;
    try {
        pathname = decodeURIComponent(requestUrl.pathname);
    } catch {
        return new Response("Invalid path", { status: 400 });
    }
    const candidate = resolve(distRoot, `.${pathname}`);
    const pathFromRoot = relative(distRoot, candidate);
    if (pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`)) {
        return new Response("Not found", { status: 404 });
    }
    const file = Bun.file(candidate === distRoot ? resolve(distRoot, "index.html") : candidate);
    if (await file.exists()) return new Response(file);
    if (pathname.startsWith("/api/") || pathname.startsWith("/ws/")) {
        return new Response("Not found", { status: 404 });
    }
    const index = Bun.file(resolve(distRoot, "index.html"));
    if (!(await index.exists())) {
        return new Response("Build the application before starting the local server.", { status: 503 });
    }
    return new Response(index);
}

function isLocalOrigin(request: Request): boolean {
    const expectedHost = `127.0.0.1:${config.hostPort}`;
    return request.headers.get("origin") === localOrigin(config.hostPort)
        && request.headers.get("host") === expectedHost;
}

function getSourceKey(request: Request): string {
    const forwardedAddress = request.headers.get("cf-connecting-ip")?.trim();
    if (forwardedAddress && /^[a-fA-F0-9:.]{1,64}$/.test(forwardedAddress)) return forwardedAddress;
    return "unknown";
}

function allowGuestConnection(sourceKey: string): boolean {
    const now = Date.now();
    for (const [key, window] of guestConnectionAttempts) {
        if (now - window.startedAt >= 60_000) guestConnectionAttempts.delete(key);
    }
    let window = guestConnectionAttempts.get(sourceKey);
    if (!window || now - window.startedAt >= 60_000) {
        window = { startedAt: now, count: 0 };
        guestConnectionAttempts.set(sourceKey, window);
    }
    window.count += 1;
    return window.count <= 20;
}

async function readWebSocketMessage(input: string | Buffer): Promise<string | null> {
    const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
    if (bytes.byteLength > maximumMessageBytes) return null;
    return typeof input === "string" ? input : new TextDecoder().decode(input);
}

function clearSocketTimer(data: { authenticationTimer: ReturnType<typeof setTimeout> | null }): void {
    if (data.authenticationTimer) clearTimeout(data.authenticationTimer);
    data.authenticationTimer = null;
}

function sendError(socket: RelaySocket, error: unknown): void {
    if (socket.readyState !== 1) return;
    const message = error instanceof Error ? error.message : "An unexpected signalling error occurred.";
    socket.send(JSON.stringify({
        v: serverSignalProtocolVersion,
        type: "error",
        message: message.slice(0, 256),
    }));
}

function jsonError(error: unknown, headers: Record<string, string> = {}): Response {
    const message = error instanceof Error ? error.message : "Unable to claim the host session.";
    const status = error instanceof ServerProtocolError && error.closeCode === 4409 ? 409 : 503;
    return Response.json({ error: message }, { status, headers: { ...headers, "Cache-Control": "no-store" } });
}

async function start(): Promise<void> {
    try {
        log("Checking the Cloudflare Tunnel installation and starting a Quick Tunnel...");
        tunnel = await startQuickTunnel(`http://127.0.0.1:${config.guestPort}`);
        if (shuttingDown) {
            tunnel.stop();
            tunnel = null;
            return;
        }
        if (tunnel.healthConfirmed) {
            log(`Quick Tunnel is reachable at ${styleURL(tunnel.url)}.`);
        } else {
            log(`Quick Tunnel URL: ${styleURL(tunnel.url)}. External reachability is still propagating.`);
        }
        log("Publishing the discovery record with the configured local Git credentials...");
        const session = await discovery.publishSession(tunnel.url);
        if (shuttingDown) {
            tunnel.stop();
            tunnel = null;
            return;
        }
        relaySession = new ServerMediatedRelaySession({
            discoverySha: session.sha,
            expiresAt: Date.parse(session.expiresAt),
            maxGuests: config.maxGuests,
            maxUnauthenticatedGuests: config.maxUnauthenticatedGuests,
        });
        sessionExpiryTimer = setTimeout(
            () => shutdown("invite expired"),
            Math.max(0, Date.parse(session.expiresAt) - Date.now()),
        );
        log(`Discovery record published as commit ${styleHighlight(session.sha)}.`);
        log(`Host UI: ${styleURL(localOrigin(config.hostPort))}.`);
        log(`Guest signalling is available through ${styleURL(tunnel.url)}.`);
        log(`Invite expires at local time ${formatLocalTimestamp(session.expiresAt)}.`);
        log(`Session limits: ${config.maxGuests} signalling guests and ${config.maxUnauthenticatedGuests} unauthenticated connections.`);
        log(styleHighlight(
            tunnel.healthConfirmed
                ? "Server-mediated live sync is ready for hosting."
                : "Host session is published; external tunnel reachability is still propagating.",
        ));
    } catch (error) {
        hostServer.stop(true);
        guestServer.stop(true);
        tunnel?.stop();
        throw error;
    }
}

let shuttingDown = false;
function shutdown(reason: string): void {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Shutting down server: ${reason}.`);
    if (sessionExpiryTimer) clearTimeout(sessionExpiryTimer);
    sessionExpiryTimer = null;
    relaySession?.close();
    hostServer.stop(true);
    guestServer.stop(true);
    tunnel?.stop();
}

process.once("SIGINT", () => shutdown("SIGINT received"));
process.once("SIGTERM", () => shutdown("SIGTERM received"));

void start().catch((error: unknown) => {
    log(styleError(`Server-mediated sync failed to start: ${error instanceof Error ? error.message : String(error)}`));
    shutdown("startup failure");
    process.exitCode = 1;
});
