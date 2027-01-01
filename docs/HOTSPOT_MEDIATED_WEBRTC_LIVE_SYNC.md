# Hotspot-mediated WebRTC live sync

WebRTC pairing is independent of the selected event and access level. A host
and guests can establish a direct connection first; event data is exchanged
only after both devices select compatible data. The existing QR Snapshot Sync
format remains unchanged. The additional signalling option is
documented in [Server-mediated WebRTC live sync](./SERVER_MEDIATED_WEBRTC_LIVE_SYNC.md).

## Pairing

1. Open **Sync methods**, then choose **Hotspot-mediated WebRTC Live Sync** on
   each device.
   This existing UI option is the hotspot-mediated flow described here and is
   available before an event is selected or unlocked.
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

Changing access level also keeps the connection open. When upgrading from
permissive to confidential access, the client continues syncing inspection
data while the confidential records load, then resumes full-data sync when
loading succeeds.

## Compact signalling token

The host offer and guest answer use the same compact binary payload in both
pairing methods. QR codes carry the raw bytes in QR byte mode; copy-and-paste
uses an unpadded Base64URL representation of those bytes. The text encoding is
not encryption. The payload contains the ICE credentials, DTLS fingerprint,
and network candidates needed to establish the connection.

The decoded binary layout is:

| Field                 |                  Size | Description                                                                                                                                                |
| --------------------- | --------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header                |                1 byte | Bit 0 is `0` for offer and `1` for answer. Bits 1-6 encode the IPv4 UDP host-candidate count minus one (1-64). Bit 7 indicates fallback candidates follow. |
| DTLS fingerprint      |              32 bytes | Raw SHA-256 certificate fingerprint.                                                                                                                       |
| ICE username fragment | 1-byte length + bytes | ASCII `ice-ufrag`.                                                                                                                                         |
| ICE password          | 1-byte length + bytes | ASCII `ice-pwd`.                                                                                                                                           |
| IPv4 candidates       |          6 bytes each | Four IPv4 address bytes followed by a big-endian UDP port.                                                                                                 |
| Fallback candidates   |              Optional | Count byte, then each full candidate line as a big-endian 16-bit length and ASCII bytes.                                                                   |

Fallback records preserve candidates not represented by the IPv4 UDP host
records, including Chromium mDNS/IPv6 candidates and TCP candidates. When no
IPv4 UDP host candidate exists, one all-zero IPv4 record is reserved as a
placeholder and at least one fallback candidate is required.

The decoder rebuilds an `RTCSessionDescriptionInit` using the role bit, the
encoded credentials and fingerprint, and the candidates. Only one host offer
may be awaiting an answer at a time; the session ID remains local and is not
part of the token. For compact IPv4 records, the decoder generates candidate
foundation and priority values; fallback candidates retain their full
attributes. After each pairing, the host prepares a fresh offer.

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
peer channels. Live snapshots also carry up to 256 recent per-event operations
for attendance, inspection, and student-removal changes. The history is stored
locally and records each change's base revision, so concurrent attendance edits
can be distinguished from ordinary catch-up and sent to the existing review
choices. Permissive snapshots include inspection operations only. Full
snapshots remain the checkpoint and compatibility path for reconnecting peers.

When a confidential guest is connected to a permissive host, the guest also
sends an AES-GCM-encrypted full snapshot. The host stores only the ciphertext
in IndexedDB and does not expose its confidential contents while permissive.
The guest retains its encrypted outbox copy until the host acknowledges durable
storage; it retries pending entries on reconnect and heartbeat.

After the host unlocks confidential access again, it decrypts queued snapshots
and applies them through the normal revision-aware merge before removing them
from its inbox. The live-sync dialog shows queued-update counts on both sides.
This requires an encrypted confidential archive; if no confidential encryption
key is available, the client reports that it cannot safely queue changes.
Storage is capped at 256 snapshots per event and direction.

## Keep-alive and offline behaviour

Each guest sends a small heartbeat every 30 seconds. If the host receives no
heartbeat or response for 60 seconds, it probes that guest and retries once
after 15 seconds. If neither probe receives a response within its 15-second
window, the host closes only that guest's connection.

The host's device count includes only guests with a heartbeat within the last
60 seconds, and the host shares that count with connected guests. The count
updates when a guest responds or becomes unresponsive.

An active local network route is required for WebRTC traffic. If the network
disappears, browser state remains in `localStorage`, data channels disconnect,
and QR Snapshot Sync remains available. A peer can be paired again with a fresh
offer/answer exchange. No signalling server or external service is used.
