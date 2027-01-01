import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    createDiscoveryCommitMessage,
    serverInviteLifetimeMs,
} from "#lib/serverMediatedProtocol";

export type GitDiscoveryRunner = (arguments_: string[]) => Promise<string>;

type GitDiscoveryDependencies = {
    repository: string;
    branch: string;
    runGit?: GitDiscoveryRunner;
};

export class GitDiscoveryRepository {
    private readonly remoteUrl: string;
    private readonly runGit: GitDiscoveryRunner;

    constructor(private readonly dependencies: GitDiscoveryDependencies) {
        if (!/^[\w.-]+\/[\w.-]+$/.test(dependencies.repository)) {
            throw new Error("The discovery repository must use owner/repository format.");
        }
        if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(dependencies.branch)
            || dependencies.branch.includes("..")
            || dependencies.branch.endsWith("/")) {
            throw new Error("The discovery branch is invalid.");
        }
        this.remoteUrl = `https://github.com/${dependencies.repository}.git`;
        this.runGit = dependencies.runGit || runGitCommand;
    }

    async publishSession(tunnelUrl: string, createdAt: Date = new Date()): Promise<{
        sha: string;
        createdAt: string;
        expiresAt: string;
    }> {
        const expiresAt = new Date(createdAt.getTime() + serverInviteLifetimeMs);
        const message = createDiscoveryCommitMessage(tunnelUrl, createdAt, expiresAt);
        const workspace = await mkdtemp(join(tmpdir(), "vex-attendance-discovery-"));
        const checkout = join(workspace, "discovery");
        try {
            await this.runGit([
                "clone",
                "--depth",
                "1",
                "--single-branch",
                "--branch",
                this.dependencies.branch,
                this.remoteUrl,
                checkout,
            ]);
            await this.runGit([
                "-C",
                checkout,
                "-c",
                "user.name=VEX Attendance System",
                "-c",
                "user.email=vex-attendance-sync@users.noreply.github.com",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--allow-empty",
                "--message",
                message,
            ]);
            const sha = await this.runGit(["-C", checkout, "rev-parse", "HEAD"]);
            if (!/^[a-f0-9]{40}$/i.test(sha)) {
                throw new Error("Git returned an invalid discovery commit SHA.");
            }
            await this.runGit([
                "-C",
                checkout,
                "push",
                "origin",
                `HEAD:refs/heads/${this.dependencies.branch}`,
            ]);
            return {
                sha,
                createdAt: createdAt.toISOString(),
                expiresAt: expiresAt.toISOString(),
            };
        } finally {
            await rm(workspace, { recursive: true, force: true });
        }
    }
}

async function runGitCommand(arguments_: string[]): Promise<string> {
    const child = Bun.spawn(["git", ...arguments_], {
        stdin: "inherit",
        stdout: "pipe",
        stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    if (exitCode !== 0) {
        const detail = stderr.trim() || stdout.trim();
        throw new Error(detail
            ? `Git discovery operation failed (${exitCode}): ${detail.slice(-500)}`
            : `Git discovery operation failed (${exitCode}).`);
    }
    return stdout.trim();
}
