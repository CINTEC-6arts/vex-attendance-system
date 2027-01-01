# Server-mediated WebRTC live sync

Server-mediated WebRTC live sync is a third sync option, alongside QR Snapshot
Sync and [hotspot-mediated WebRTC live sync](./HOTSPOT_MEDIATED_WEBRTC_LIVE_SYNC.md).
It adds short-code pairing and server-relayed WebRTC signalling. Once the
connection is established, attendance data continues to travel over the
existing WebRTC DataChannel protocol.

## How it works

The host runs the signalling service on the same machine as the host browser.
Both host and guests use the published GitHub Pages application. The host page
connects to the local host-control endpoint, while the service starts a
Cloudflare Quick Tunnel for guest signalling and publishes a short-lived
discovery record as a commit to `CINTEC-6arts/upload-bin`, on the
`message-board` branch.

The host opens the published application, selects **Server-mediated WebRTC
Live Sync**, and chooses **Host from this machine**. The browser claims the
host session and opens its host-control WebSocket at the local server address
(by default `http://127.0.0.1:43117`). It creates a random invite secret,
registers it with the service, and displays a code to share privately with
guests.

Guests open the hosted application, select the same sync method, and enter the
code. Their browser searches recent discovery commits using the code's
two-character SHA locator, ignores expired or invalid records, and connects to
the matching tunnel. After the signalling service verifies the remaining six
characters, it relays WebRTC offers and answers between that guest and the
host. Each guest gets an independent WebRTC connection.

The tunnel is used only for discovery-assisted signalling. After a DataChannel
opens, the guest signalling socket closes and attendance data travels directly
over WebRTC. Both server-mediated and hotspot-mediated pairing use the same
revision-aware snapshot channel. Snapshots carry up to 256 recent per-event
operations for attendance, inspection, and student-removal changes; base revisions
identify concurrent attendance edits for review. Permissive snapshots include
inspection operations only, and full snapshots remain the checkpoint and
compatibility path. Event passwords, access tiers, and peer authentication
remain unchanged.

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

When startup succeeds, the terminal prints the local host-control URL, tunnel
URL, discovery commit SHA, and invite expiry. Keep the host browser on the
published GitHub Pages application; do not open the local host-control URL as a
web page. The host uses that URL only for signalling requests. Keep the service
running while guests pair. A session expires after 30 minutes; restart the
service to create a new tunnel and invite.

For local development, the frontend may be served separately at
`http://127.0.0.1:5500`. Host API and WebSocket requests still go to port 43117;
guest signalling and the Cloudflare Tunnel use port 43118.

Server and Cloudflare Tunnel output is timestamped to the host machine's local
time. Startup messages show listener setup, tunnel readiness, discovery
publishing, session limits, and local invite expiry. Pairing secrets are never
logged.

Cloudflare may issue a tunnel URL before its DNS and edge are reachable. The
server checks the guest health endpoint for up to 60 seconds; if propagation is
still pending, it keeps the tunnel alive and publishes the invite rather than
discarding the URL. Guests may need to wait briefly before joining.

The host-control and guest-signalling ports are fixed and bind to loopback:

| Port    | Service                                                                 |
| ------- | ----------------------------------------------------------------------- |
| `43117` | Local host API and host WebSocket; the host page remains on GitHub Pages. |
| `43118` | Guest WebSocket signalling and the tunnel health endpoint.              |
| `5500`  | Optional local frontend origin; this port is not used by either server. |

`GUEST_ALLOWED_ORIGINS` defaults to
`https://cintec-6arts.github.io,http://127.0.0.1:5500,http://127.0.0.1:43117`.
It can be set to a comma-separated list of browser origins.
| `MAX_GUESTS`                 | `8`                                                    | Maximum authenticated guests being signalled at the same time.            |
| `MAX_UNAUTHENTICATED_GUESTS` | `16`                                                   | Maximum unauthenticated guest sockets awaiting a pairing code.            |

The discovery repository and branch are fixed in the shared protocol module so
the server publisher and browser lookup cannot silently use different
locations.

## Discovery and pairing details

The public commit message contains only a discovery record:

```text
vex-live-session
tunnel-url: https://<quick-tunnel-host>
created-at: <ISO-8601 timestamp>
expires-at: <ISO-8601 timestamp>
```

The commit SHA supplies an 8-bit public locator. The six-character pairing
code packs that locator together with the private secret and diffuses them
across all six characters; it has no visible locator prefix. The character set
is defined by `pairingCodeAlphabet` in the shared protocol module.

Input is case-insensitive and whitespace is ignored. Punctuation, including
hyphens, is part of the code rather than a formatting separator. The secret is
sent only to the host's local service and the selected tunnel endpoint; it is
not stored in the repository or included in the discovery record.

Two SHA characters can match multiple commits. The guest checks recent commits
in branch order and uses the newest matching, valid, unexpired record. The
browser reports repository/API failures and missing or expired codes
explicitly so the guest can retry or request a fresh code.

## Network and browser requirements

The host browser stays on the published HTTPS application and connects to the
local host-control endpoint. Host claim and WebSocket requests are accepted
only from the published application, local development origin, or local
host-control origin, and only when addressed to the exact loopback host header.
The browser may ask permission for the published site to access the local
network; allow that access for the host to connect. The tunnel exposes only the
guest-signalling listener; it does not expose the host-control endpoint.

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
- Signalling messages are validated and size-limited. The service rejects guest origins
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
