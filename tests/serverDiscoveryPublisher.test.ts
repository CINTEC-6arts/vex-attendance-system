import { expect, test } from "bun:test";
import { GitDiscoveryRepository } from "../server/discovery";

const sha = "ab1234567890abcdef1234567890abcdef123456";

test("discovery publishing creates and pushes an empty metadata commit with local Git", async () => {
    const commands: string[][] = [];
    const discovery = new GitDiscoveryRepository({
        repository: "CINTEC-6arts/upload-bin",
        branch: "message-board",
        runGit: async (arguments_) => {
            commands.push(arguments_);
            return arguments_.at(-1) === "HEAD" ? sha : "";
        },
    });
    const createdAt = new Date("2027-01-01T00:00:00.000Z");

    const result = await discovery.publishSession(
        "https://sample.trycloudflare.com",
        createdAt,
    );

    expect(result).toEqual({
        sha,
        createdAt: createdAt.toISOString(),
        expiresAt: "2027-01-01T00:30:00.000Z",
    });
    expect(commands[0]).toContain("https://github.com/CINTEC-6arts/upload-bin.git");
    expect(commands[1]).toContain("--allow-empty");
    expect(commands[1].at(-1)).toContain("https://sample.trycloudflare.com");
    expect(commands[2]).toEqual(expect.arrayContaining(["rev-parse", "HEAD"]));
    expect(commands[3]).toEqual(expect.arrayContaining([
        "push",
        "origin",
        "HEAD:refs/heads/message-board",
    ]));
});

test("discovery publisher rejects malformed commit identities and remote branches", async () => {
    const discovery = new GitDiscoveryRepository({
        repository: "CINTEC-6arts/upload-bin",
        branch: "message-board",
        runGit: async () => "not-a-sha",
    });
    const invalidBranch = (): GitDiscoveryRepository => new GitDiscoveryRepository({
        repository: "CINTEC-6arts/upload-bin",
        branch: "--upload",
        runGit: async () => "",
    });

    expect(invalidBranch).toThrow("The discovery branch is invalid.");
    await expect(discovery.publishSession("https://sample.trycloudflare.com"))
        .rejects.toThrow("Git returned an invalid discovery commit SHA.");
});
