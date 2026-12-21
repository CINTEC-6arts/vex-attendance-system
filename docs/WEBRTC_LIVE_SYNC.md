# Browser-only WebRTC live sync

WebRTC pairing is independent of the selected event and access level. A host
and guests can establish a direct connection first; event data is exchanged
only after both devices select compatible data. The existing QR Snapshot Sync
format remains unchanged.

## Pairing

1. Open **Sync methods**, then choose **WebRTC Live Sync** on each device.
   This is available before an event is selected or unlocked.
2. Connect devices to the same local network or hotspot.
3. Choose **QR** or **Copy and paste** on both devices. Both methods transfer
   the same WebRTC offer and answer.
4. On the host, press **Host** and transfer its offer to the guest. The guest
   accepts the offer and returns an answer; the host applies that answer.
5. Once connected, select the same event on both devices. Sync begins when the
   event and the fingerprint for an allowed data tier match.

Repeat pairing once for each guest. After a guest connects, the host
automatically prepares another offer. Closing the live-sync dialog leaves
connections running; use **Disconnect** to close all live connections on the
current device.

Changing or clearing an event keeps the connection open. Snapshots pause until
both devices have selected the same event and their data fingerprints match.
The devices exchange event ID, access level, and applicable fingerprints only
after the data channel opens.

## Signalling payloads

Offers and answers contain only a type marker, session ID, and WebRTC SDP.
They do not require or include event IDs, access levels, or dataset
fingerprints. New signals are pretty-printed JSON and are not compressed, so
the full SDP can be inspected before simplifying it. Previously generated
compressed signals remain accepted.

```json
{
  "t": "webrtc-offer",
  "v": 1,
  "session": "random-session-id",
  "sdp": {}
}
```

```json
{
  "t": "webrtc-answer",
  "v": 1,
  "session": "random-session-id",
  "sdp": {}
}
```

## Data compatibility and privacy

Connected peers announce their current event, access tier, and applicable
dataset fingerprints using `vex-state:` messages. Snapshots use the existing
`SyncPayload` format with the `vex-sync:` prefix and are sent only when peers
select the same event and have compatible fingerprints.

Matching confidential access and full-data fingerprints permit attendance,
inspection, and note sync. Otherwise, matching inspection fingerprints permit
inspection-status and team-note sync only. Permissive snapshots exclude
attendance statuses, removed-student state, and student notes. Incompatible
events or fingerprints pause data sync without disconnecting the peers.

The host receives guest snapshots and broadcasts its local snapshot to open
peer channels. Incoming live snapshots continue through the existing conflict
review flow.

## Keep-alive and offline behaviour

Each guest sends a small heartbeat every 30 seconds. If the host receives no
heartbeat or response for 60 seconds, it probes that guest and retries once
after 15 seconds. If neither probe receives a response within its 15-second
window, the host closes only that guest's connection.

An active local network route is required for WebRTC traffic. If the network
disappears, browser state remains in `localStorage`, data channels disconnect,
and QR Snapshot Sync remains available. A peer can be paired again with a fresh
offer/answer exchange. No signalling server or external service is used.
