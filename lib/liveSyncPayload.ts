import type { SyncPayload } from "../src/core";

export function createPermissiveLiveSnapshot(
    payload: SyncPayload,
    inspectionHash: string,
): SyncPayload {
    let permissiveLive: SyncPayload["live"];
    if (payload.live) {
        const devices: string[] = [];
        const deviceIndices = new Map<string, number>();
        const inspection = payload.live.revisions.inspection.map(([index, counter, deviceIndex]) => {
            const deviceId = payload.live!.revisions.devices[deviceIndex];
            let permissiveDeviceIndex = deviceIndices.get(deviceId);
            if (permissiveDeviceIndex === undefined) {
                permissiveDeviceIndex = devices.length;
                devices.push(deviceId);
                deviceIndices.set(deviceId, permissiveDeviceIndex);
            }
            return [index, counter, permissiveDeviceIndex] as [number, number, number];
        });
        permissiveLive = {
            sequence: payload.live.sequence,
            revisions: {
                devices,
                attendance: [],
                inspection,
                removedStudents: [],
            },
        };
    }
    return {
        v: payload.v,
        m: "permissive",
        e: payload.e,
        h: inspectionHash,
        s: "",
        i: payload.i,
        r: [],
        d: payload.d,
        n: {
            teams: payload.n.teams,
            students: [],
        },
        ...(permissiveLive ? { live: permissiveLive } : {}),
    };
}
