import { expect, test } from "bun:test";
import { resolveServerDiscoveryRecord } from "#src/sync/live/serverDiscovery";

const discoverySha = "ab1234567890abcdef1234567890abcdef123456";
const activeCommit = {
    sha: discoverySha,
    commit: {
        message: [
            "vex-live-session/v1",
            "tunnel-url: https://active.trycloudflare.com",
            "created-at: 2026-01-01T00:00:00.000Z",
            "expires-at: 2026-01-01T00:30:00.000Z",
        ].join("\n"),
    },
};

function createFetcher(response: Response): typeof fetch {
    return Object.assign(
        async (_input: RequestInfo | URL, _init?: RequestInit) => response,
        { preconnect: fetch.preconnect },
    );
}

test("discovery selects the newest active commit matching the pairing-code locator", async () => {
    const fetcher = createFetcher(new Response(JSON.stringify([
        {
            sha: `ab${"0".repeat(38)}`,
            commit: {
                message: [
                    "vex-live-session/v1",
                    "tunnel-url: https://expired.trycloudflare.com",
                    "created-at: 2025-12-31T23:00:00.000Z",
                    "expires-at: 2025-12-31T23:30:00.000Z",
                ].join("\n"),
            },
        },
        activeCommit,
    ])));

    const result = await resolveServerDiscoveryRecord("ab-a1b2c3", fetcher, Date.parse("2026-01-01T00:01:00.000Z"));

    expect(result.code).toBe("ABA1B2C3");
    expect(result.record.tunnelUrl).toBe("https://active.trycloudflare.com");
});

test("discovery reports an active API failure instead of treating it as a missing code", async () => {
    const fetcher = createFetcher(new Response("unavailable", { status: 503 }));

    await expect(resolveServerDiscoveryRecord("ABA1B2C3", fetcher))
        .rejects.toThrow("Could not look up the server pairing code (503).");
});
