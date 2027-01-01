# Proposed server-backed live-sync protocol

**Status: design proposal; not implemented.**

This document describes the proposed replacement for manually transferring
WebRTC offers and answers. The current browser-only QR and WebRTC flows remain
unchanged until the new protocol is implemented and tested.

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

| Component | Responsibility |
| --- | --- |
| Local server | Runs on the host machine, starts the Quick Tunnel, publishes a discovery commit, registers the host's invite secret, and relays signalling messages. |
| Host browser | Claims the host role through a local endpoint, receives the discovery commit SHA, generates and registers the invite secret, and creates a WebRTC peer for each guest. |
| Discovery repository | Stores public session metadata, including the tunnel URL. It does not store the pairing code or invite secret. |
| Guest browser | Resolves the typed code to a discovery record, connects to its tunnel URL, authenticates to the signalling server, and exchanges WebRTC signalling with the host. |
| WebRTC DataChannel | Carries the existing live-sync protocol after the peer connection is established. The tunnel does not carry this data. |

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

Discovery is best-effort: a newly pushed commit may not be immediately visible
through the repository API. Guests should report lookup or API failures
explicitly and allow retrying. The repository write credential stays on the
local server and is never sent to browsers.

## Host startup and registration

1. The local server starts on its configured port and starts the Quick Tunnel.
2. Once the tunnel is available, the server publishes a discovery commit and
   retains the full commit SHA and active tunnel/session state.
3. The host browser calls an explicit host-claim endpoint on loopback, such as
   `127.0.0.1:<port>`. This action establishes the host role; arbitrary
   requests to the server do not.
4. The server returns the full discovery commit SHA to the host browser.
5. The host browser generates the six-character random invite secret, combines
   it with the SHA prefix, and registers the secret with the local server.
6. The host displays the eight-character code for the user to type on guest
   devices.

The server retains the invite secret only for the active session, preferably
as a verifier rather than plaintext. Starting a new host session invalidates
the previous invite. The exact local endpoint paths are implementation
details.

## Guest join and WebRTC signalling

1. The guest enters the pairing code. The application normalises its case and
   separates the two-character locator from the six-character secret.
2. The guest fetches recent discovery commits from the dedicated repository,
   selects the newest unexpired matching record, and reads its tunnel URL.
3. The guest connects to the signalling endpoint using `wss://` and sends the
   invite secret as its first application message. The secret should not be
   placed in a URL or query string.
4. The server validates the secret before accepting signalling messages. It
   creates a distinct guest connection identity and associates it with the
   active host session.
5. The host creates a WebRTC offer for that guest. The server relays the
   existing compact offer token to the guest; the guest returns its answer
   through the same signalling connection.
6. The existing WebRTC DataChannel opens. The current live-sync authentication,
   event/access-tier checks, snapshot exchange, and merge behaviour continue
   over that channel.

The current signalling implementation gathers ICE candidates before producing
the offer or answer. The first server-backed version can relay those existing
compact signalling tokens without introducing trickle-candidate messages.
Signalling messages must be associated with the correct guest so offers and
answers cannot be crossed between peers.

The signalling server is not a WebRTC data relay. WebRTC connectivity across
different networks may require STUN configuration and, for restrictive NATs,
a TURN service. Cloudflare Tunnel only provides reachability to the signalling
server.

## Security and operational requirements

- Treat the discovery repository and tunnel URL as public.
- Keep invite secrets, event passwords, and GitHub write credentials out of
  commits, browser logs, and server logs.
- Validate the local host-claim route and guest signalling route separately.
  Do not infer a caller's role from the HTTP `Host` header or
  `request.url` hostname.
- Authenticate the guest before relaying an offer or other signalling data.
  Apply short invite expiry, failed-attempt throttling, connection limits, and
  message-size limits.
- Expire discovery records and server-side invite state. A stale commit may
  remain in Git history, but it must not make an expired tunnel/session
  usable.
- Use HTTPS/WSS for remote access. Verify the browser's loopback, CORS, and
  local-network requirements for the actual deployment origin.
- The app's existing event-password and live-sync proof flow remains
  responsible for event-data access; the pairing code does not replace it.

## Decisions to confirm before implementation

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
validate paths and roles before upgrading a WebSocket, authenticate the guest
before relaying messages, register the host's invite secret with the local
server, and check tunnel readiness before publishing a usable discovery
record.
