import {
    serverDevelopmentOrigin,
    serverGuestPort,
    serverHostOrigin,
    serverHostPort,
    serverPublishedOrigin,
} from "#lib/serverMediatedProtocol";

export type ServerConfig = {
    hostPort: number;
    guestPort: number;
    allowedHostOrigins: Set<string>;
    allowedGuestOrigins: Set<string>;
    maxGuests: number;
    maxUnauthenticatedGuests: number;
};

export function readServerConfig(environment: NodeJS.ProcessEnv = process.env): ServerConfig {
    const allowedHostOrigins = new Set([serverHostOrigin, serverDevelopmentOrigin, serverPublishedOrigin]);
    const allowedGuestOrigins = new Set(
        (environment.GUEST_ALLOWED_ORIGINS
            || [
                serverPublishedOrigin,
                serverDevelopmentOrigin,
                serverHostOrigin,
            ].join(","))
            .split(",")
            .map((origin) => origin.trim())
            .filter(Boolean),
    );
    for (const origin of allowedGuestOrigins) {
        let url: URL;
        try {
            url = new URL(origin);
        } catch {
            throw new Error("GUEST_ALLOWED_ORIGINS must contain valid origins.");
        }
        if (url.origin !== origin || (url.protocol !== "https:" && url.protocol !== "http:")) {
            throw new Error("GUEST_ALLOWED_ORIGINS must contain origins without paths.");
        }
    }

    return {
        hostPort: serverHostPort,
        guestPort: serverGuestPort,
        allowedHostOrigins,
        allowedGuestOrigins,
        maxGuests: readBoundedInteger(environment.MAX_GUESTS, 8, 1, 16),
        maxUnauthenticatedGuests: readBoundedInteger(environment.MAX_UNAUTHENTICATED_GUESTS, 16, 1, 64),
    };
}

export function isAllowedHostRequest(origin: string | null, host: string | null, config: ServerConfig): boolean {
    return origin !== null
        && config.allowedHostOrigins.has(origin)
        && host === `127.0.0.1:${config.hostPort}`;
}

export function getHostCorsHeaders(origin: string | null, config: ServerConfig): Record<string, string> {
    if (!origin || !config.allowedHostOrigins.has(origin)) return {};
    return {
        "Access-Control-Allow-Origin": origin,
        "Vary": "Origin",
    };
}

function readBoundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
        throw new Error(`Expected a whole number from ${minimum} to ${maximum}.`);
    }
    return parsed;
}
