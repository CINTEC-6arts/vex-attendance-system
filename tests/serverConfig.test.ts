import { expect, test } from "bun:test";
import {
    serverDevelopmentOrigin,
    serverGuestPort,
    serverHostOrigin,
    serverHostPort,
    serverPublishedOrigin,
} from "#lib/serverMediatedProtocol";
import { getHostCorsHeaders, isAllowedHostRequest, readServerConfig } from "../server/config";

test("local Git authentication removes any server-side token requirement", () => {
    const config = readServerConfig({ HOST_PORT: "5500", GUEST_PORT: "5501" });

    expect(config.hostPort).toBe(serverHostPort);
    expect(config.guestPort).toBe(serverGuestPort);
    expect(config.hostPort).not.toBe(5500);
    expect(config.allowedHostOrigins.has(serverHostOrigin)).toBe(true);
    expect(config.allowedHostOrigins.has(serverDevelopmentOrigin)).toBe(true);
    expect(config.allowedHostOrigins.has(serverPublishedOrigin)).toBe(true);
    expect(config.allowedGuestOrigins.has(serverPublishedOrigin)).toBe(true);
});

test("host signalling accepts only published and local application origins", () => {
    const config = readServerConfig({});
    const host = `127.0.0.1:${serverHostPort}`;

    expect(isAllowedHostRequest(serverDevelopmentOrigin, host, config)).toBe(true);
    expect(isAllowedHostRequest(serverPublishedOrigin, host, config)).toBe(true);
    expect(getHostCorsHeaders(serverDevelopmentOrigin, config)).toEqual({
        "Access-Control-Allow-Origin": serverDevelopmentOrigin,
        "Vary": "Origin",
    });
    expect(getHostCorsHeaders(serverPublishedOrigin, config)).toEqual({
        "Access-Control-Allow-Origin": serverPublishedOrigin,
        "Vary": "Origin",
    });
    expect(isAllowedHostRequest("http://127.0.0.1:5501", host, config)).toBe(false);
    expect(isAllowedHostRequest("https://example.com", host, config)).toBe(false);
    expect(isAllowedHostRequest(serverDevelopmentOrigin, "127.0.0.1:5500", config)).toBe(false);
});
