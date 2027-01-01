import { bin, install, Tunnel } from "cloudflared";
import { validateTunnelUrl } from "#lib/serverMediatedProtocol";
import { log, styleURL } from "#server/log";

export type QuickTunnel = {
    url: string;
    reachabilityConfirmed: boolean;
    stop(): void;
};

export async function startQuickTunnel(
    localUrl: string,
    fetcher: typeof fetch = fetch,
    timeoutMs: number = 60_000,
): Promise<QuickTunnel> {
    await install(bin, {});
    log(`Starting cloudflared tunnel for ${styleURL(localUrl)}...`);
    const tunnel = Tunnel.quick(localUrl);
    try {
        const rawUrl = await waitForUrl(tunnel, timeoutMs);
        const url = validateTunnelUrl(rawUrl);
        log(`Tunnel established at ${styleURL(url)}, waiting for it to become reachable...`);
        const reachabilityConfirmed = await waitForReachability(tunnel, url, fetcher, timeoutMs);
        if (reachabilityConfirmed) {
            log(`Tunnel is now reachable at ${styleURL(url)}.`);
        } else {
            log(`Tunnel is still propagating after ${timeoutMs / 1_000} seconds; continuing startup.`);
        }
        return {
            url,
            reachabilityConfirmed,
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

export async function checkTunnelReachability(url: string, fetcher: typeof fetch = fetch): Promise<boolean> {
    const hostname = new URL(url).hostname;
    try {
        const dnsResponse = await fetcher(
            `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
            {
                headers: { accept: "application/dns-json" },
                signal: AbortSignal.timeout(3_000),
                cache: "no-store",
            },
        );
        if (dnsResponse.ok) {
            const dnsResult = await dnsResponse.json() as { Answer?: unknown };
            const answers = Array.isArray(dnsResult.Answer) ? dnsResult.Answer : [];
            if (answers.some(isIpv4Answer)) return true;
        }
    } catch {
        // A failed DNS lookup is transient; still try the tunnel URL.
    }

    try {
        const response = await fetcher(url, {
            method: "HEAD",
            signal: AbortSignal.timeout(3_000),
            cache: "no-store",
        });
        return response.status > 0;
    } catch {
        return false;
    }
}

function isIpv4Answer(answer: unknown): boolean {
    return typeof answer === "object"
        && answer !== null
        && "type" in answer
        && answer.type === 1
        && "data" in answer
        && typeof answer.data === "string";
}

async function waitForReachability(
    tunnel: Tunnel,
    url: string,
    fetcher: typeof fetch,
    timeoutMs: number,
): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    let delay = 500;
    let tunnelExited = false;
    const onExit = (): void => { tunnelExited = true; };
    tunnel.once("exit", onExit);
    try {
        while (Date.now() < deadline && !tunnelExited) {
            const reachable = await checkTunnelReachability(url, fetcher);
            if (tunnelExited) break;
            if (reachable) return true;
            await new Promise((resolve) => setTimeout(resolve, delay));
            delay = Math.min(delay * 1.3, 3_000);
        }
    } finally {
        tunnel.off("exit", onExit);
    }
    if (tunnelExited) throw new Error("Cloudflare Quick Tunnel exited before it became reachable.");
    return false;
}
