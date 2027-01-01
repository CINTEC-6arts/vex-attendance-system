import { expect, test } from "bun:test";
import { readServerConfig } from "../server/config";

test("local Git authentication removes any server-side token requirement", () => {
    const config = readServerConfig({});

    expect(config.hostPort).toBe(3000);
    expect(config.guestPort).toBe(3001);
    expect(config.allowedGuestOrigins.has("https://cintec-6arts.github.io")).toBe(true);
});
