export function countRecentLiveSyncHeartbeats(
    heartbeats: readonly (number | null)[],
    now: number,
    timeout: number,
): number {
    return heartbeats.filter((heartbeat) =>
        heartbeat !== null && now - heartbeat < timeout
    ).length;
}
