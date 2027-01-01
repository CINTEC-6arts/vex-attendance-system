import type { LivePeerSyncState } from "#lib/liveSyncState";

export type LocalLivePeerStateDependencies = {
    getEventId(): string | null;
    getAccessLevel(): "confidential" | "permissive" | null;
    getDeviceId(): string;
    getRecordCount(): number;
    getTeamCount(): number;
    isProofRequired(): boolean;
    getDatasetHash(): Promise<string>;
    getInspectionDatasetHash(): Promise<string>;
};

export function createLocalLivePeerState(dependencies: LocalLivePeerStateDependencies) {
    async function get(): Promise<LivePeerSyncState> {
        const eventId = dependencies.getEventId();
        const accessLevel = dependencies.getAccessLevel();
        if (!eventId || !accessLevel
            || (accessLevel === "confidential" && !dependencies.getRecordCount())
            || (accessLevel === "permissive" && !dependencies.getTeamCount())) {
            return {
                v: 1,
                deviceId: dependencies.getDeviceId(),
                eventId,
                accessLevel: null,
                proofRequired: false,
                datasetHash: null,
                inspectionHash: null,
            };
        }
        return {
            v: 1,
            deviceId: dependencies.getDeviceId(),
            eventId,
            accessLevel,
            proofRequired: dependencies.isProofRequired(),
            datasetHash: accessLevel === "confidential" ? await dependencies.getDatasetHash() : null,
            inspectionHash: await dependencies.getInspectionDatasetHash(),
        };
    }

    return { get };
}
