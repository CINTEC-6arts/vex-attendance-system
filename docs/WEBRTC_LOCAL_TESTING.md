# Local WebRTC sync testing

The local Sync Lab runs the real app in two isolated Chromium instances on one
computer. It builds a synthetic event archive in a temporary directory, uses
the app's normal offer/answer QR flow, and relays the QR canvases between
virtual cameras. No event data, camera hardware, second device, hotspot, or
public signalling service is needed.

## Run the automated scenarios

```powershell
bun install
bun run test:sync
```

The runner builds a temporary copy of the app and runs end-to-end checks for:

- confidential guest proof and attendance/inspection/note syncing;
- popup closing while connections remain active;
- recovery when one complete sync message is deliberately dropped, without a
  later user update;
- concurrent updates to different students and conflicting updates to one
  student, including deterministic convergence;
- permissive guest payload restrictions;
- rejection of a modified confidential proof;
- a hub pairing with a second guest, preserving that peer's initial conflict
  handling while an existing guest updates;
- heartbeat and probe timeouts closing a non-responsive guest.

Use `bun run test:sync -- --scenario=permissive` to run a matching scenario by
name. Other useful selectors include `popup`, `proof`, and `heartbeat`.

## Open two browser windows for manual testing

```powershell
bun run sync:lab
```

The HUB and GUEST windows each load the same synthetic event with confidential
access. By default, the runner starts **Host** in HUB and **Guest** in GUEST,
then relays their QR canvases between virtual cameras. Wait for both panels to
show that they are connected. The app's normal scanner, WebRTC connection, and
live-sync code remain in use. The relay pauses when both sides connect. Close
both windows to stop the runner and remove its temporary data. Only Google's
font hosts are allowed external requests in this mode so Material icons can
load; automated tests continue to block all external requests.

To start the pairing flow manually instead:

```powershell
bun run sync:lab -- --manual-pair
```

To start the guest in permissive mode:

```powershell
bun run sync:lab -- --guest-permissive
```

The **Local Sync Lab** panel is test-only and injected by the runner. It can
pause/resume QR relaying, drop, delay, or duplicate the next selected outgoing
message, corrupt a confidential proof, silence heartbeats/probe responses, and
accelerate the hub's timeout clock. Its status shows when the host offer and
guest answer have been relayed, and displays relay errors. The regular app UI
remains available for changing attendance, inspection statuses, and notes.
Click **Disconnect** in the app and resume the QR relay to pair again.

To corrupt the proof before pairing, use `--manual-pair`, pause QR relay in
HUB, start Host and Guest, choose **Confidential proof** in GUEST's panel and
click **Corrupt next proof**, then resume QR relay in HUB.

The automated build uses the same deterministic virtual camera and fault
controls but runs headlessly. If Playwright cannot find its Chromium build,
install it with:

```powershell
bunx playwright-core install chromium
```

`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` can be set to use an existing local
Chromium-based browser instead.

Fault injection is at the app's `RTCDataChannel.send()` boundary, so dropped,
delayed, and duplicate cases test application handling of whole messages. It
does not emulate loss of an individual underlying SCTP/IP packet, which the
browser's reliable data channel normally retransmits itself.
