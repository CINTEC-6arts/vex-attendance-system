import { expect, test } from "bun:test";
import { createLiveSnapshotQueue } from "#src/sync/live/shared/snapshotQueue";

test("live snapshot queue serialises work and continues after a rejected task", async () => {
    const queue = createLiveSnapshotQueue({
        receiveSnapshot: async () => {},
        showError: () => {},
    });
    const order: string[] = [];
    let releaseFirst: () => void = () => {};
    const firstTask = queue.run(async () => {
        order.push("first-start");
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
        order.push("first-end");
    });
    const secondTask = queue.run(async () => {
        order.push("second");
    });

    await Promise.resolve();
    expect(order).toEqual(["first-start"]);
    releaseFirst();
    await Promise.all([firstTask, secondTask]);
    expect(order).toEqual(["first-start", "first-end", "second"]);

    await expect(queue.run(async () => { throw new Error("failed task"); })).rejects.toThrow("failed task");
    await queue.run(async () => { order.push("after-failure"); });
    expect(order.at(-1)).toBe("after-failure");
});

test("queued live snapshots skip stale work and report only current failures", async () => {
    let received = 0;
    const errors: unknown[] = [];
    const queue = createLiveSnapshotQueue({
        receiveSnapshot: async () => {
            received += 1;
            throw new Error("snapshot failed");
        },
        showError: (error) => { errors.push(error); },
    });
    queue.queueSnapshot("stale", undefined, () => false);
    await queue.run(async () => {});

    expect(received).toBe(0);
    expect(errors).toHaveLength(0);

    queue.queueSnapshot("current", undefined, () => true);
    await queue.run(async () => {});

    expect(received).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toEqual(new Error("snapshot failed"));
});
