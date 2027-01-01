import { bin, install, Tunnel } from "cloudflared";
import { validateTunnelUrl } from "#lib/serverMediatedProtocol";
import { log } from "#server/log";

export type QuickTunnel = {
    url: string;
    healthConfirmed: boolean;
    stop(): void;
};

export async function startQuickTunnel(
    localUrl: string,
    fetcher: typeof fetch = fetch,
    timeoutMs: number = 60_000,
): Promise<QuickTunnel> {
    await install(bin, {});
    const tunnel = Tunnel.quick(localUrl);
    try {
        const rawUrl = await waitForUrl(tunnel, timeoutMs);
        const url = validateTunnelUrl(rawUrl);
        const healthConfirmed = await waitForHealth(tunnel, url, fetcher, timeoutMs);
        return {
            url,
            healthConfirmed,
            stop: () => { tunnel.stop(); },
        };
    } catch (error) {
        tunnel.stop();
        throw error;
    }
}

function waitForUrl(tunnel: Tunnel, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
        const cleanup = (): void => {
            clearTimeout(timeout);
            tunnel.off("url", onUrl);
            tunnel.off("error", onError);
            tunnel.off("exit", onExit);
        };
        const onUrl = (url: string): void => {
            cleanup();
            resolve(url);
        };
        const onError = (error: Error): void => {
            cleanup();
            reject(new Error("Cloudflare Quick Tunnel failed to start.", { cause: error }));
        };
        const onExit = (code: number | null): void => {
            cleanup();
            reject(new Error(`Cloudflare Quick Tunnel exited before startup (${code ?? "unknown"}).`));
        };
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error("Cloudflare Quick Tunnel did not provide a URL before the startup timeout."));
        }, timeoutMs);
        tunnel.once("url", onUrl);
        tunnel.once("error", onError);
        tunnel.once("exit", onExit);
    });
}

async function waitForHealth(
    tunnel: Tunnel,
    url: string,
    fetcher: typeof fetch,
    timeoutMs: number,
): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    let delay = 500;
    let tunnelExited = false;
    let dnsReady = false;
    const hostname = new URL(url).hostname;
    const onExit = (): void => { tunnelExited = true; };
    tunnel.once("exit", onExit);
    try {
        while (Date.now() < deadline && !tunnelExited) {
            try {
                if (!dnsReady) {
                    // Avoid caching NXDOMAIN locally before Cloudflare publishes the new tunnel hostname.
                    const dnsResponse = await fetcher(
                        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
                        {
                            headers: { accept: "application/dns-json" },
                            signal: AbortSignal.timeout(3_000),
                            cache: "no-store",
                        },
                    );
                    if (!dnsResponse.ok) {
                        lastError = new Error(`Cloudflare DNS lookup returned ${dnsResponse.status}.`);
                    } else {
                        const dnsResult = await dnsResponse.json() as { Answer?: unknown };
                        const answers = Array.isArray(dnsResult.Answer) ? dnsResult.Answer : [];
                        dnsReady = answers.some((answer) => (
                            typeof answer === "object"
                            && answer !== null
                            && "type" in answer
                            && answer.type === 1
                            && "data" in answer
                            && typeof answer.data === "string"
                        ));
                        if (!dnsReady) {
                            lastError = new Error("Cloudflare has not published the tunnel hostname to DNS yet.");
                        }
                    }
                }

                if (dnsReady) {
                    const response = await fetcher(`${url}/healthz`, {
                        signal: AbortSignal.timeout(3_000),
                        cache: "no-store",
                    });
                    if (response.ok && (await response.text()) === "ok") return true;
                    lastError = new Error(`Tunnel health endpoint returned ${response.status}.`);
                }
            } catch (error) {
                lastError = error;
            }
            await new Promise((resolve) => setTimeout(resolve, delay));
            delay = Math.min(delay * 1.3, 3_000);
        }
    } finally {
        tunnel.off("exit", onExit);
    }
    if (tunnelExited) throw new Error("Cloudflare Quick Tunnel exited before it became reachable.");
    const detail = lastError instanceof Error ? ` Last check: ${lastError.message}` : "";
    log(`Cloudflare Quick Tunnel did not become reachable within ${timeoutMs / 1_000} seconds; keeping it alive while DNS and edge propagation continue.${detail}`);
    return false;
}
