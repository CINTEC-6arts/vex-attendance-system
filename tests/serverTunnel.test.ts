import { expect, test } from "bun:test";
import { checkTunnelReachability } from "#server/tunnel";

const tunnelUrl = "https://sample.trycloudflare.com";

function createFetcher(
    implementation: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): typeof fetch {
    return Object.assign(implementation, { preconnect: fetch.preconnect });
}

test("tunnel reachability probes HTTP even when DNS has not published an address", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetcher = createFetcher(async (input, init) => {
        const url = String(input);
        calls.push({ url, method: init?.method ?? "GET" });
        if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
            return Response.json({ Answer: [] });
        }
        return new Response(null, { status: 503 });
    });

    expect(await checkTunnelReachability(tunnelUrl, fetcher)).toBe(true);
    expect(calls).toEqual([
        {
            url: "https://cloudflare-dns.com/dns-query?name=sample.trycloudflare.com&type=A",
            method: "GET",
        },
        { url: tunnelUrl, method: "HEAD" },
    ]);
});

test("tunnel reachability accepts a published DNS address without waiting for HTTP", async () => {
    let requestCount = 0;
    const fetcher = createFetcher(async () => {
        requestCount += 1;
        return Response.json({ Answer: [{ type: 1, data: "198.41.200.1" }] });
    });

    expect(await checkTunnelReachability(tunnelUrl, fetcher)).toBe(true);
    expect(requestCount).toBe(1);
});

test("tunnel reachability treats transient DNS and HTTP failures as pending", async () => {
    const fetcher = createFetcher(async (input) => {
        if (String(input).startsWith("https://cloudflare-dns.com/dns-query")) {
            return Response.json({ Answer: [] });
        }
        throw new Error("Temporary name resolution failure.");
    });

    expect(await checkTunnelReachability(tunnelUrl, fetcher)).toBe(false);
});
