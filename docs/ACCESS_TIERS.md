# Event access tiers

Each event in `vex-attendance-system-data/dataList.json` has a
`confidentialPassword` for full attendance access and a `permissivePassword`
for inspection-only access. Set both to distinct, non-empty passwords to
enable both tiers. A permissive password cannot be configured without a
confidential password.

Events marked `developmentOnly` in `dataList.json` are included when packing
data locally, but are omitted by the production `bun run build` command.

The build produces separate encrypted archives for the two tiers. The
confidential archive contains student/event data and images, but excludes
dates of birth from the packed `data.csv`. Other source columns, including
proof-submission and division-eligibility fields, are retained. The permissive
archive contains only `inspection.csv`, with each team's
code, division, and organisation; it contains no student names, attendance
details, dates of birth, schools, or images. If `permissivePassword` is `null`,
no inspection-only archive is generated for that event.

The confidential interface shows compact warnings for students marked outside
their division's age range, missing proof/consent, or missing an image. A blank
`withinDivisionAgeRange` value is treated as unknown. Blank school and image
values are handled without preventing the event from loading. Rows with a
`duplicatedIn` team code show a duplicate warning with that code.

Keep event passwords in the private event-data configuration and use different
passwords for each access tier. Rebuild the site with `bun run build` after
changing the event data or either password.

Attendance, inspection, and note changes are recorded in a local append-only
changelog in the browser, including the previous and new note text. The
confidential attendance export is a ZIP
containing `attendance.csv` and the selected event's `changelog.csv`. The
history stays on the device where each change was made; synced changes are
recorded locally with their sync source and the sender's device ID. Local
changes are attributed to `Hub (this device)`. Exported history includes both
a short device label and full device ID. Sync payloads require device identity;
older local changelog entries without device identity are labelled
`Unknown device` in exports.

Team notes are available in both access tiers, while student notes are
confidential-only. Confidential QR sync and confidential live-sync peers carry
both kinds of notes.
Inspection statuses sync in QR snapshots in both access tiers and in live sync
between a confidential hub and either access tier. A permissive live client
receives inspection statuses and team notes only; attendance statuses, removed
students, and student notes are excluded. Permissive QR sync has the same
limited data scope and rejects confidential snapshots. Attendance exports
include both team and student notes.

Live-sync clients are initially limited to permissive data. The hub sends full
confidential snapshots only after verifying a one-time proof derived from the
confidential archive password. A client-supplied access-tier claim alone does
not grant confidential live-sync access.

Confidential users can mark students as removed. Removed students remain visible
for restoration but are excluded from attendance tallies and team-wide status
changes. Removal state is saved locally and included in confidential QR/live
sync. Every removal or restoration, whether made locally or received through
sync, is recorded in the changelog with its source and device identity.
