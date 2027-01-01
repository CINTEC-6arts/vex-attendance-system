# Server-mediated WebRTC live sync

**Status: design proposal; not implemented.**

This document describes a proposed additional signalling option alongside
both QR Snapshot Sync and the current
[QR-mediated WebRTC live sync](./QR_MEDIATED_WEBRTC_LIVE_SYNC.md), which
transfers offers and answers using QR codes or copy-and-paste. It does not
replace either existing option; both remain independently available.

## Coexistence and fallback

The application will retain three distinct sync options:

1. **QR Snapshot Sync** transfers a one-off snapshot and remains available as
   the snapshot fallback.
2. **QR-mediated WebRTC live sync** remains the existing real-time option,
   using QR or copy-and-paste to exchange WebRTC signalling.
3. **Server-mediated WebRTC live sync** adds typed-code pairing and server-
   relayed signalling, while reusing the live-sync DataChannel protocol.

When implemented, server-mediated live sync must be added as a separate
choice; it must not replace or repurpose either existing entry point. A
failure or unavailable server-mediated connection leaves the other methods
available for the user to select. Automatic handoff between methods is not
part of this proposal.

## Goals and constraints

- The host browser and the local signalling server run on the same machine.
- Guests join by typing a short pairing code; QR scanning is not required.
- The pairing code is at most eight alphanumeric characters and is
  case-insensitive. It is shared personally between devices and is not
  published to the discovery repository.
- A Cloudflare Quick Tunnel exposes the local server to guests.
- A dedicated Git repository carries discovery records. Publishing the tunnel
  URL there is acceptable.
- WebSocket carries pairing and WebRTC signalling. Existing WebRTC DataChannel
  traffic remains responsible for live-sync data.
- Existing event passwords and live-sync authentication continue to control
  which event data a peer may receive.

## Roles and components

| Component            | Responsibility                                                                                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local server         | Runs on the host machine, starts the Quick Tunnel, publishes a discovery commit, registers the host's invite secret, and relays signalling messages.                                                      |
| Host browser         | Claims the host role through a local endpoint, receives the discovery commit SHA, generates and registers the invite secret, and keeps a host-control connection open to receive guest signalling events. |
| Discovery repository | Stores public session metadata, including the tunnel URL. It does not store the pairing code or invite secret.                                                                                            |
| Guest browser        | Resolves the typed code to a discovery record, connects to its tunnel URL, authenticates to the signalling server, and exchanges WebRTC signalling with the host.                                         |
| WebRTC DataChannel   | Carries the existing live-sync protocol after the peer connection is established. The tunnel does not carry this data.                                                                                    |

The tunnel URL is an address, not a credential. A guest who knows the URL but
does not have a valid invite secret must not be allowed to exchange signalling
messages.

## Pairing code

The provisional format is:

```text
HHSSSSSS
```

- `HH` is the first two hexadecimal characters of the discovery commit SHA.
  This is a public locator, not a secret.
- `SSSSSS` is a cryptographically random, case-insensitive alphanumeric invite
  secret. The host browser sends it to the local server for registration. It
  must not be included in a commit or logged.
- The server associates the invite secret with the active host session and
  validates it when a guest joins.
- Guest input is normalised to a consistent case; optional separators such as
  spaces or hyphens may be ignored.

Two SHA characters can match multiple commits. That is acceptable for this
single-user discovery repository: guests search recent commits on the
designated branch, discard expired or invalid records, and select the newest
matching record. The implementation should fail clearly if it cannot resolve
an active record rather than silently choosing an unrelated session.

The six-character secret is short-lived and only intended for this manually
shared invitation flow. The server must limit failed attempts, expire the
invite, cap unauthenticated connections, and reject signalling until the
invite is validated. Existing event-password and live-sync authentication
remain separate controls for access to event data.

Six alphanumeric characters provide a limited search space (about 31 bits for
36 possible characters). The out-of-band sharing assumption prevents the code
from being published with discovery metadata, but does not prevent online
guessing. Apply both per-source throttling and a total failed-attempt limit for
the active invite, then expire or temporarily lock the invite after repeated
failures.

## Discovery record

The server publishes a commit after its tunnel URL is available. The commit
message should contain a strict, versioned record, for example:

```text
vex-live-session/v1
tunnel-url: https://<quick-tunnel-host>
created-at: <ISO-8601 timestamp>
expires-at: <ISO-8601 timestamp>
```

The commit SHA is the record identifier. The record must not contain the
pairing code, invite secret, event password, or attendance data. Guests use
the repository's branch and commit API to find recent records whose SHA begins
with the code's `HH` locator, then choose the newest unexpired record.
Use the repository branch's commit order or committer time for recency, not
the author timestamp. Paginate recent commits as needed; if no unexpired
matching record is found, ask the guest to retry or request a fresh code.

Discovery is best-effort: a newly pushed commit may not be immediately visible
through the repository API. Guests should report lookup or API failures
explicitly and allow retrying. The repository write credential stays on the
local server and is never sent to browsers.

## Host startup and registration

1. The local server starts its host-control and guest-signalling listeners.
   The host-control listener is bound to loopback and is not exposed through
   the tunnel.
2. The server starts the Quick Tunnel, verifies that the public URL reaches
   its health endpoint, and publishes a discovery commit. It retains the full
   commit SHA and active tunnel/session state.
3. The server reports itself as ready only after the tunnel check and
   discovery commit push succeed. A host claim made earlier receives a clear
   not-ready response and can be retried; the server must not return an old
   commit SHA.
4. The host browser calls an explicit host-claim endpoint on loopback, such as
   `127.0.0.1:<port>`. This action establishes the host role; arbitrary
   requests to the server do not. The server returns the full discovery
   commit SHA and a short-lived, one-use host-control ticket.
5. The host browser opens a persistent WebSocket to the loopback-only
   host-control listener and presents the ticket as its first application
   message. The server associates this socket with the active host session.
   This connection is required so the server can notify the host when guests
   arrive and deliver their offers and answers.
6. The host browser generates the six-character random invite secret, combines
   it with the SHA prefix, and registers the secret with the local server.
   The host displays the eight-character code for the user to type on guest
   devices.

Using separate loopback-only host-control and tunnel-facing guest-signalling
listeners avoids deciding whether a request is from the host based on its
`Host` header. Configure the Quick Tunnel to expose only the
guest-signalling listener. If one listener is used instead, the implementation
needs an equally reliable way to distinguish direct host-control requests
from requests forwarded through the tunnel.

The server retains the invite secret only for the active session, preferably
as a verifier rather than plaintext. Starting a new host session invalidates
the previous invite and host-control ticket. The exact local endpoint paths
are implementation details.

## Guest join and WebRTC signalling

1. The guest enters the pairing code. The application normalises its case and
   separates the two-character locator from the six-character secret.
2. The guest fetches recent discovery commits from the dedicated repository,
   selects the newest unexpired matching record, and reads its tunnel URL.
3. The guest connects to the signalling endpoint using `wss://` and sends the
   invite secret as its first application message. The secret should not be
   placed in a URL or query string.
4. The server validates the secret before accepting signalling messages. It
   creates a distinct guest connection identity and notifies the host over
   the host-control WebSocket.
5. The host creates a WebRTC offer for that guest and sends it to the server
   with the guest identity. The server relays the existing compact offer
   token to that guest. The guest returns its answer through its signalling
   WebSocket, and the server routes it back to the host.
6. The existing WebRTC DataChannel opens. The current live-sync authentication,
   event/access-tier checks, snapshot exchange, and merge behaviour continue
   over that channel.

Each signalling message should include a protocol version, message type, and
guest identity where applicable. A guest's offer, answer, disconnect, or
failure must affect only that guest's WebRTC peer. The current gathered-ICE
offer/answer format can be relayed without introducing trickle-candidate
messages in the first version.

The signalling server is not a WebRTC data relay. WebRTC connectivity across
different networks may require STUN configuration and, for restrictive NATs,
a TURN service. Cloudflare Tunnel only provides reachability to the signalling
server.

The initial connectivity plan should configure a STUN server on each
`RTCPeerConnection` and test host/guest pairs on separate networks. If direct
ICE connectivity fails in supported networks, add a TURN relay and provide
short-lived TURN credentials. If TURN is out of scope, document that some
network combinations may not connect; the Quick Tunnel is not a substitute
for TURN.

## Security and operational requirements

- Treat the discovery repository and tunnel URL as public.
- Keep invite secrets, event passwords, and GitHub write credentials out of
  commits, browser logs, and server logs.
- Validate the local host-claim route and guest signalling route separately.
  Do not infer a caller's role from the HTTP `Host` header or
  `request.url` hostname.
- Authenticate the guest before relaying an offer or other signalling data.
  The guest secret arrives in the first WebSocket application message, so it
  cannot be checked before the WebSocket upgrade. Validate the route before
  upgrading, then require authentication within a short timeout and relay no
  messages until it succeeds. Apply failed-attempt throttling, connection
  limits, and message-size limits.
- Expire discovery records and server-side invite state. A stale commit may
  remain in Git history, but it must not make an expired tunnel/session
  usable.
- Use HTTPS/WSS for remote access. Verify the browser's loopback, CORS, and
  local-network requirements for the actual deployment origin. Serving the
  host UI from the local server would avoid some cross-origin restrictions; if
  the UI remains remotely hosted, allow only its expected origin and handle
  browser local-network permission requirements. Origin checks complement
  host authentication and are not authentication by themselves.
- The app's existing event-password and live-sync proof flow remains
  responsible for event-data access; the pairing code does not replace it.

## Decisions to confirm before implementation

- Whether to use separate host-control and guest-signalling listeners, as
  proposed above, or a single listener with a trusted host-authentication
  mechanism.
- Invite lifetime and whether the same code may admit multiple guests until
  expiry. Reusable invites fit the current host behaviour of preparing offers
  for additional guests.
- Maximum connected guests and whether the signalling WebSocket remains open
  after a DataChannel is established.
- The STUN/TURN strategy for guests on different networks.
- The discovery record's exact marker/encoding and expiry duration.
- Browser permissions and CORS behaviour for a host page calling the local
  server.

## Prototype notes

The prototype in `prototype-draft` is exploratory. In particular, it must
validate paths before upgrading a WebSocket, then authenticate guests in the
first application message before relaying anything. It also needs the
host-control connection and invite registration described above, and must
check tunnel readiness before publishing a usable discovery record.
