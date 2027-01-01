import {
    createDiscoveryCommitMessage,
    serverInviteLifetimeMs,
} from "#lib/serverMediatedProtocol";

type GitHubDiscoveryDependencies = {
    token: string;
    repository: string;
    branch: string;
    fetcher?: typeof fetch;
};

type GitHubObject = Record<string, unknown>;

export class GitHubDiscoveryRepository {
    private readonly fetcher: typeof fetch;
    private readonly repositoryPath: string;

    constructor(private readonly dependencies: GitHubDiscoveryDependencies) {
        this.fetcher = dependencies.fetcher || fetch;
        if (!/^[\w.-]+\/[\w.-]+$/.test(dependencies.repository)) {
            throw new Error("DISCOVERY_REPOSITORY must use owner/repository format.");
        }
        if (!dependencies.branch || dependencies.branch.startsWith("-")) {
            throw new Error("DISCOVERY_BRANCH is invalid.");
        }
        this.repositoryPath = `repos/${dependencies.repository}`;
    }

    async publishSession(tunnelUrl: string, createdAt: Date = new Date()): Promise<{
        sha: string;
        createdAt: string;
        expiresAt: string;
    }> {
        const expiresAt = new Date(createdAt.getTime() + serverInviteLifetimeMs);
        const message = createDiscoveryCommitMessage(tunnelUrl, createdAt, expiresAt);
        const encodedBranch = encodeURIComponent(this.dependencies.branch);
        const ref = await this.request(
            `${this.repositoryPath}/git/ref/heads/${encodedBranch}`,
            { method: "GET" },
        );
        const parentSha = nestedString(ref, "object", "sha");
        const parent = await this.request(`${this.repositoryPath}/git/commits/${parentSha}`, { method: "GET" });
        const treeSha = nestedString(parent, "tree", "sha");
        const commit = await this.request(`${this.repositoryPath}/git/commits`, {
            method: "POST",
            body: JSON.stringify({
                message,
                tree: treeSha,
                parents: [parentSha],
            }),
        });
        const sha = requiredString(commit, "sha");
        const update = await this.request(`${this.repositoryPath}/git/refs/heads/${encodedBranch}`, {
            method: "PATCH",
            body: JSON.stringify({ sha, force: false }),
        });
        if (requiredString(update, "object", "sha") !== sha) {
            throw new Error("GitHub did not confirm the discovery commit.");
        }
        return {
            sha,
            createdAt: createdAt.toISOString(),
            expiresAt: expiresAt.toISOString(),
        };
    }

    private async request(path: string, init: { method: string; body?: string }): Promise<GitHubObject> {
        const response = await this.fetcher(`https://api.github.com/${path}`, {
            method: init.method,
            headers: {
                Accept: "application/vnd.github+json",
                Authorization: `Bearer ${this.dependencies.token}`,
                "Content-Type": "application/json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
            ...(init.body ? { body: init.body } : {}),
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
            throw new Error(`GitHub discovery request failed (${response.status}).`);
        }
        let value: unknown;
        try {
            value = await response.json();
        } catch {
            throw new Error("GitHub returned an invalid discovery response.");
        }
        if (!isObject(value)) throw new Error("GitHub returned an invalid discovery response.");
        return value;
    }
}

function nestedString(value: GitHubObject, objectKey: string, key: string): string {
    const object = value[objectKey];
    if (!isObject(object)) throw new Error("GitHub returned an invalid discovery response.");
    return requiredString(object, key);
}

function requiredString(value: GitHubObject, key: string, nestedKey?: string): string {
    if (nestedKey) return nestedString(value, key, nestedKey);
    const field = value[key];
    if (typeof field !== "string" || !field) {
        throw new Error("GitHub returned an invalid discovery response.");
    }
    return field;
}

function isObject(value: unknown): value is GitHubObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
