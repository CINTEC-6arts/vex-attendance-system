import { expect, test } from "bun:test";
import { createDeferredSnapshotValidator } from "#src/sync/live/shared/deferredSnapshotValidation";

const metadata = {
    sequence: 1,
    revisions: {
        defaultDeviceId: "sender",
        devices: ["sender"],
        attendance: [[0, 2, 0]],
        inspection: [],
        removedStudents: [[0, 3, 0]],
    },
};

const envelope = {
    v: 1 as const,
    id: "snapshot",
    eventId: "event",
    datasetHash: "hash",
    senderDeviceId: "sender",
    recipientDeviceId: "recipient",
    hostSessionId: "session",
    sequence: 1,
    iv: "iv",
    ciphertext: "ciphertext",
};

function payload(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
        v: 6,
        m: "confidential",
        e: "event",
        h: "hash",
        d: { id: "sender", role: "device" },
        live: metadata,
        ...overrides,
    });
}

test("deferred snapshot validator accepts matching authenticated metadata", () => {
    const validate = createDeferredSnapshotValidator({
        getRecipientDeviceId: () => "recipient",
        getRevisionLengths: () => ({ attendance: 1, inspection: 0, removedStudents: 1 }),
    });

    expect(() => validate(payload(), envelope)).not.toThrow();
});

test("deferred snapshot validator rejects mismatched recipient, sender, and sequence", () => {
    const validate = createDeferredSnapshotValidator({
        getRecipientDeviceId: () => "other-recipient",
        getRevisionLengths: () => ({ attendance: 1, inspection: 0, removedStudents: 1 }),
    });

    expect(() => validate(payload(), envelope)).toThrow(
        "The encrypted update metadata does not match its snapshot.",
    );
    expect(() => validate(payload({ live: { ...metadata, sequence: 2 } }), envelope)).toThrow(
        "The encrypted update metadata does not match its snapshot.",
    );
    expect(() => validate(payload({
        d: { id: "unexpected-sender", role: "device" },
    }), envelope)).toThrow("The encrypted update metadata does not match its snapshot.");
});
