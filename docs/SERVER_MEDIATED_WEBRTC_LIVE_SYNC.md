# Server-mediated WebRTC live sync

Server-mediated WebRTC live sync is a third sync option, alongside QR Snapshot
Sync and [hotspot-mediated WebRTC live sync](./HOTSPOT_MEDIATED_WEBRTC_LIVE_SYNC.md).
It adds short-code pairing and server-relayed WebRTC signalling. Once the
connection is established, attendance data continues to travel over the
existing WebRTC DataChannel protocol.

## How it works

The host runs the application and signalling service on the same machine. The
service starts a Cloudflare Quick Tunnel for its guest-signalling listener and
publishes a short-lived discovery record as a commit to
`CINTEC-6arts/upload-bin`, on the `message-board` branch.

The host opens the local application, selects **Server-mediated WebRTC Live
Sync**, and chooses **Host from this machine**. The browser claims the host
session, creates a random invite secret, and registers it over a local
host-control WebSocket. It then displays an eight-character code to share
privately with guests.

Guests open the hosted application, select the same sync method, and enter the
code. Their browser searches recent discovery commits using the code's
two-character SHA locator, ignores expired or invalid records, and connects to
the matching tunnel. After the signalling service verifies the remaining six
characters, it relays WebRTC offers and answers between that guest and the
host. Each guest gets an independent WebRTC connection.

The tunnel is used only for discovery-assisted signalling. After a DataChannel
opens, the guest signalling socket closes and attendance data travels directly
over WebRTC. Event passwords, access tiers, peer authentication, and existing
merge behaviour remain unchanged.

## Running the host service

Build the application and start the service from the repository root:

```powershell
bun install --frozen-lockfile
bun run build
bun run server
```

The service publishes discovery records with the native `git` executable. It
clones the discovery repository into a temporary directory, creates an empty
metadata commit, pushes it, and removes the temporary checkout. Git inherits
the current user's configured credential helpers, so sign in with the local
Git credential manager and ensure that account has push access to
`CINTEC-6arts/upload-bin`. No GitHub token is required. The commit author is
the VEX Attendance System service identity; no local Git author configuration
is needed. Complete any first-use credential-manager prompt in the console or
browser.

Cloudflare Quick Tunnel's `cloudflared` executable is installed by the
`cloudflared` package when the service starts.

When startup succeeds, the terminal prints the local host URL, tunnel URL,
discovery commit SHA, and invite expiry. Open the printed host URL exactly
(by default `http://127.0.0.1:3000`) on the host machine. Keep the service
running while guests pair. A session expires after 30 minutes; restart the
service to create a new tunnel and invite.

Server and Cloudflare Tunnel output is timestamped to the host machine's local
time. Startup messages show listener setup, tunnel readiness, discovery
publishing, session limits, and local invite expiry. Pairing secrets are never
logged.

Cloudflare may issue a tunnel URL before its DNS and edge are reachable. The
server checks the guest health endpoint for up to 60 seconds; if propagation is
still pending, it keeps the tunnel alive and publishes the invite rather than
discarding the URL. Guests may need to wait briefly before joining.

The host-control listener and guest-signalling listener bind to loopback by
default:

| Setting                      | Default                                                | Purpose                                                                   |
| ---------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------- |
| `HOST_PORT`                  | `3000`                                                 | Serves the host application and local host-control routes.                |
| `GUEST_PORT`                 | `3001`                                                 | Guest WebSocket signalling and the tunnel health endpoint.                |
| `GUEST_ALLOWED_ORIGINS`      | `https://cintec-6arts.github.io,http://127.0.0.1:3000` | Comma-separated browser origins allowed to open guest signalling sockets. |
| `MAX_GUESTS`                 | `8`                                                    | Maximum authenticated guests being signalled at the same time.            |
| `MAX_UNAUTHENTICATED_GUESTS` | `16`                                                   | Maximum unauthenticated guest sockets awaiting a pairing code.            |

The discovery repository and branch are fixed in the shared protocol module so
the server publisher and browser lookup cannot silently use different
locations.

## Discovery and pairing details

The public commit message contains only a versioned record:

```text
vex-live-session/v1
tunnel-url: https://<quick-tunnel-host>
created-at: <ISO-8601 timestamp>
expires-at: <ISO-8601 timestamp>
```

The commit SHA is the public two-character locator. The pairing code has this
shape:

```text
HHSSSSSS
```

`HH` is the uppercase first two hexadecimal characters of the commit SHA.
`SSSSSS` is a cryptographically random six-character alphanumeric secret.
Input is case-insensitive, and spaces or hyphens are ignored. The secret is
sent only to the host's local service and the selected tunnel endpoint; it is
not stored in the repository or included in the discovery record.

Two SHA characters can match multiple commits. The guest checks recent commits
in branch order and uses the newest matching, valid, unexpired record. The
browser reports repository/API failures and missing or expired codes
explicitly so the guest can retry or request a fresh code.

## Network and browser requirements

The host browser must use the local URL printed by the service. Host claim
requests are accepted only from that exact loopback origin and host header.
The tunnel exposes only the guest-signalling listener; it does not expose the
host-control endpoint.

Guest WebSocket requests must use an origin in `GUEST_ALLOWED_ORIGINS`. The
default includes the hosted application origin. If the application is hosted
elsewhere, add its exact origin to this setting and restart the service.

Both host and guest WebRTC peers use
`stun:stun.l.google.com:19302`. No TURN relay is configured. Some restrictive
NATs, firewalls, or network policies may prevent a direct WebRTC connection.
In that case, use hotspot-mediated live sync when both devices can share a
local network, or QR Snapshot Sync for a one-off transfer. The Quick Tunnel
does not relay DataChannel traffic and is not a substitute for TURN.

## Security and limits

- The discovery record and tunnel URL are public; they contain no invite code,
  event password, or attendance data.
- Git uses the host user's configured credential helper; credentials are not
  placed in the discovery commit or sent to browsers.
- Host claim uses a one-use ticket that expires after 30 seconds. Guest
  authentication is required within five seconds of opening its WebSocket.
- Signalling is versioned and size-limited. The service rejects guest origins
  not explicitly allowed and does not relay messages before invite
  authentication.
- Pairing attempts are limited to five per source per minute. One
  hundred failed invite attempts lock the invite for five minutes. Guest
  connection attempts are limited to 20 per source per minute.
- A session accepts up to eight concurrent authenticated signalling guests
  and 16 unauthenticated sockets. Once a guest's DataChannel is established,
  its signalling socket closes and that slot is available for another guest.
- The invite and discovery record expire after 30 minutes. The local service
  shuts down when the session expires.
- The pairing code controls entry to signalling only. Existing event password,
  access-tier, and live-sync peer-authentication checks continue to govern
  access to event data.

Server-mediated sync is an additional method, not an automatic fallback. If
the service, discovery API, or WebRTC connection is unavailable, the other
sync options remain available to select.
