import type { SyncPayload } from "#lib/syncTypes";

export function createPermissiveLiveSnapshot(
    payload: SyncPayload,
    inspectionHash: string,
): SyncPayload {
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
    };
}
