import {
    parseDiscoveryCommit,
    parsePairingCode,
    serverDiscoveryBranch,
    serverDiscoveryRepository,
    type ServerDiscoveryRecord,
} from "#lib/serverMediatedProtocol";

const commitsPerPage = 100;
const maximumPages = 5;

type GitHubCommit = {
    sha: string;
    commit: { message: string };
};

export async function resolveServerDiscoveryRecord(
    rawPairingCode: string,
    fetcher: typeof fetch = fetch,
    now: number = Date.now(),
): Promise<{ code: string; record: ServerDiscoveryRecord }> {
    const code = parsePairingCode(rawPairingCode);
    for (let page = 1; page <= maximumPages; page += 1) {
        const url = new URL(`https://api.github.com/repos/${serverDiscoveryRepository}/commits`);
        url.searchParams.set("sha", serverDiscoveryBranch);
        url.searchParams.set("per_page", String(commitsPerPage));
        url.searchParams.set("page", String(page));
        const response = await fetcher(url, {
            headers: { Accept: "application/vnd.github+json" },
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
            throw new Error(`Could not look up the server pairing code (${response.status}).`);
        }
        const value: unknown = await response.json();
        if (!Array.isArray(value)) throw new Error("The discovery repository returned invalid commit data.");
        for (const candidate of value) {
            const commit = parseCommit(candidate);
            if (!commit || !commit.sha.toUpperCase().startsWith(code.locator)) continue;
            const record = parseDiscoveryCommit(commit.sha, commit.commit.message, now);
            if (record) return { code: code.normalized, record };
        }
        if (value.length < commitsPerPage) break;
    }
    throw new Error("No unexpired server session matches that pairing code. Check the code or ask the host for a new one.");
}

export function createServerWebSocketUrl(record: ServerDiscoveryRecord): string {
    const url = new URL(record.tunnelUrl);
    url.protocol = "wss:";
    url.pathname = "/ws";
    return url.toString();
}

function parseCommit(value: unknown): GitHubCommit | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Partial<GitHubCommit>;
    if (typeof record.sha !== "string"
        || !record.commit
        || typeof record.commit !== "object"
        || typeof record.commit.message !== "string") return null;
    return { sha: record.sha, commit: { message: record.commit.message } };
}
