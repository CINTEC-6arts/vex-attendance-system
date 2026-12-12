# Browser-only WebRTC live sync

This implementation uses a one-laptop-to-many-devices star. The Windows
laptop or other selected browser acts as the live-sync host. Phones and
Windows clients join it over local WebRTC data channels.

The existing QR snapshot format remains the fallback.

## Pairing

1. Open **Sync attendance and notes** or **Sync inspection statuses and team
   notes**, then choose **WebRTC Live Sync** on every device.
2. On the host, connect guest devices to the host device's hotspot and press
   **Host**. The host must use confidential access.
3. The host shows its QR code and scanner side by side. A guest device points
   its camera at the host QR code.
4. The host QR contains an offer and a session identifier.
5. The guest presses **Guest**, scans the host QR, and then displays an answer
   QR.
6. The host scans the answer QR. A guest may use confidential or permissive
   access.

Repeat the pairing sequence once for each joining device. The host does not
need to create a peer connection to a phone before the phone is on the same
local network or hotspot.

After a guest connects, the host automatically generates a fresh pairing QR for
the next device. The host can also generate a new pairing QR manually without
disconnecting existing guests. Closing the live-sync popup stops camera
scanning but keeps live connections running. Reopen **WebRTC Live Sync** to
resume scanning. Use **Disconnect** to close all live connections from the
current device.

## Signalling payloads

Offer:

```json
{
  "t": "webrtc-offer",
  "v": 1,
  "e": "event-id",
  "h": "data.csv fingerprint",
  "ih": "inspection data fingerprint",
  "session": "random-session-id",
  "sdp": {}
}
```

Answer:

```json
{
  "t": "webrtc-answer",
  "v": 1,
  "e": "event-id",
  "h": "fingerprint for the guest's access tier",
  "m": "confidential or permissive",
  "session": "random-session-id",
  "sdp": {}
}
```

The QR payload prefixes identify each message:

- `vex-offer:`
- `vex-answer:`

SDP candidates are included after ICE gathering completes, so no STUN or
TURN service is required on a private hotspot or LAN.

The host offer includes both the full-data fingerprint (`h`) and the
inspection-only fingerprint (`ih`). The guest answer identifies its access
tier; permissive guests use the inspection-only fingerprint.
The host does not trust that tier claim to grant confidential data. It first
sends a random challenge over the data channel and verifies a response derived
from the confidential archive password before sending full snapshots.

## Attendance messages

Connected data channels use the existing packed `SyncPayload` format, prefixed
with `vex-sync:`:

```text
vex-sync:<existing JSON snapshot>
```

Attendance, inspection, and team-note changes are queued and sent as complete
snapshots. Snapshots use the existing event ID and the fingerprint for the
recipient's access tier. Incoming live snapshots pass through the existing
conflict-review flow.

The host currently receives client snapshots and broadcasts its local snapshot
to open peer channels. A client does not directly broadcast to other clients.
Confidential guests receive the full snapshot. Permissive guests receive a
projected snapshot containing inspection statuses and team notes only; it
excludes attendance statuses, removed-student state, and student notes. A
confidential guest that switches to permissive access remains connected and
notifies the host to limit subsequent snapshots. Switching back to confidential
access requires disconnecting and joining again.

New live snapshots include per-channel sequence numbers and sparse per-field
logical revisions for attendance, inspection, and removed-student state.
Revisions use a counter and a stable device-ID tie-break so concurrent edits
converge without overwriting unrelated changes. Initial conflict handling is
tracked independently for each peer. Heartbeats report the latest sent and
received snapshot sequences; if a peer has not received the latest snapshot,
the sender retransmits a full snapshot, including when no further user change
occurs. Snapshots from older peers without revision metadata retain the
existing merge behaviour.

## Keep-alive

Each guest sends a small heartbeat every 30 seconds. If the hub receives no
heartbeat or response for 60 seconds, it probes that guest and retries once
after 15 seconds. If neither probe receives a response within its 15-second
window, the hub closes only that guest's connection. Since the hub checks every
5 seconds, a silent peer is removed about 90-95 seconds after its last response.
The same heartbeat also carries snapshot sequence acknowledgements for recovery;
this is separate from the connection liveness timeout.

## Offline behaviour

An active hotspot or LAN route is still required for WebRTC traffic. If the
network disappears:

- Browser state remains in `localStorage`.
- `data` channels enter disconnected/failed states.
- Existing QR snapshot sync remains available.
- A peer can be paired again with a fresh offer/answer exchange.

This implementation is browser-only and does not require a public server.
