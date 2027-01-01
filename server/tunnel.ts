import { bin, install, Tunnel } from "cloudflared";
import { validateTunnelUrl } from "#lib/serverMediatedProtocol";
import { log } from "#server/logger";

export type QuickTunnel = {
    url: string;
    stop(): void;
};

export async function startQuickTunnel(
    localUrl: string,
    fetcher: typeof fetch = fetch,
    timeoutMs: number = 60_000,
): Promise<QuickTunnel> {
    await install(bin, {});
    const tunnel = Tunnel.quick(localUrl);
    tunnel.on("stdout", (output: string) => logTunnelOutput("stdout", output));
    tunnel.on("stderr", (output: string) => logTunnelOutput("stderr", output));
    try {
        const rawUrl = await waitForUrl(tunnel, timeoutMs);
        const url = validateTunnelUrl(rawUrl);
        await waitForHealth(tunnel, url, fetcher, timeoutMs);
        return {
            url,
            stop: () => { tunnel.stop(); },
        };
    } catch (error) {
        tunnel.stop();
        throw error;
    }
}

function logTunnelOutput(stream: "stdout" | "stderr", output: string): void {
    output.split(/\r?\n/).forEach((line) => {
        const message = line.trim();
        if (message) log(`cloudflared ${stream}: ${message}`);
    });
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
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    let delay = 500;
    let tunnelExited = false;
    const onExit = (): void => { tunnelExited = true; };
    tunnel.once("exit", onExit);
    try {
        while (Date.now() < deadline && !tunnelExited) {
            try {
                const response = await fetcher(`${url}/healthz`, {
                    signal: AbortSignal.timeout(3_000),
                    cache: "no-store",
                });
                if (response.ok && (await response.text()) === "ok") return;
                lastError = new Error(`Tunnel health endpoint returned ${response.status}.`);
            } catch (error) {
                lastError = error;
            }
            await new Promise((resolve) => setTimeout(resolve, delay));
            delay = Math.min(delay * 1.5, 3_000);
        }
    } finally {
        tunnel.off("exit", onExit);
    }
    if (tunnelExited) throw new Error("Cloudflare Quick Tunnel exited before it became reachable.");
    throw new Error("Cloudflare Quick Tunnel did not become reachable before the startup timeout.", {
        cause: lastError,
    });
}
