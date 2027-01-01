import { expect, test } from "bun:test";
import { createLocalLivePeerState } from "#src/sync/live/shared/peerState";

test("local peer state with no loaded event data does not advertise sync access", async () => {
    const state = createLocalLivePeerState({
        getEventId: () => "event",
        getAccessLevel: () => "confidential",
        getDeviceId: () => "device",
        getRecordCount: () => 0,
        getTeamCount: () => 0,
        isProofRequired: () => true,
        getDatasetHash: async () => "dataset",
        getInspectionDatasetHash: async () => "inspection",
    });

    expect(await state.get()).toEqual({
        v: 1,
        deviceId: "device",
        eventId: "event",
        accessLevel: null,
        proofRequired: false,
        datasetHash: null,
        inspectionHash: null,
    });
});

test("local peer state calculates only the hashes required for its access tier", async () => {
    let datasetHashCalls = 0;
    let inspectionHashCalls = 0;
    let accessLevel: "confidential" | "permissive" = "confidential";
    const state = createLocalLivePeerState({
        getEventId: () => "event",
        getAccessLevel: () => accessLevel,
        getDeviceId: () => "device",
        getRecordCount: () => 2,
        getTeamCount: () => 1,
        isProofRequired: () => true,
        getDatasetHash: async () => {
            datasetHashCalls += 1;
            return "dataset";
        },
        getInspectionDatasetHash: async () => {
            inspectionHashCalls += 1;
            return "inspection";
        },
    });

    expect(await state.get()).toMatchObject({
        accessLevel: "confidential",
        proofRequired: true,
        datasetHash: "dataset",
        inspectionHash: "inspection",
    });
    accessLevel = "permissive";
    expect(await state.get()).toMatchObject({
        accessLevel: "permissive",
        proofRequired: true,
        datasetHash: null,
        inspectionHash: "inspection",
    });
    expect(datasetHashCalls).toBe(1);
    expect(inspectionHashCalls).toBe(2);
});
