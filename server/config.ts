export type ServerConfig = {
    hostPort: number;
    guestPort: number;
    allowedGuestOrigins: Set<string>;
    maxGuests: number;
    maxUnauthenticatedGuests: number;
};

export function readServerConfig(environment: NodeJS.ProcessEnv = process.env): ServerConfig {
    const hostPort = readPort(environment.HOST_PORT, 3000);
    const guestPort = readPort(environment.GUEST_PORT, 3001);
    if (hostPort === guestPort) throw new Error("HOST_PORT and GUEST_PORT must be different.");

    const allowedGuestOrigins = new Set(
        (environment.GUEST_ALLOWED_ORIGINS
            || "https://cintec-6arts.github.io,http://127.0.0.1:3000")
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
        hostPort,
        guestPort,
        allowedGuestOrigins,
        maxGuests: readBoundedInteger(environment.MAX_GUESTS, 8, 1, 16),
        maxUnauthenticatedGuests: readBoundedInteger(environment.MAX_UNAUTHENTICATED_GUESTS, 16, 1, 64),
    };
}

function readPort(value: string | undefined, fallback: number): number {
    if (!value) return fallback;
    return readBoundedInteger(value, fallback, 1024, 65535);
}

function readBoundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
    if (!value) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
        throw new Error(`Expected a whole number from ${minimum} to ${maximum}.`);
    }
    return parsed;
}
