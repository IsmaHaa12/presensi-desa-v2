# Phase 3 attendance verification

**Ready for review in isolated development with synthetic data. Real credentials, real employee data, and production deployment remain NO-GO.** [Draft Phase 3 PR #3](https://github.com/IsmaHaa12/presensi-desa-v2/pull/3)

## Phase 2 merge review

The reviewed Phase 2 head was `6f32c932bdb13042da86c23025f3245336d245ab`. The review checked the six administrator endpoints, activation and deactivation, session revocation, version checks, atomic employee and audit writes, and constrained runtime privileges and provisioning. The database functions use controlled schema resolution and revoke public execution. The CI evidence included 63 integration tests, 6 Chromium tests, 10 HTTP smoke checks, 11 database privilege denials and a logical restore. The phase remained suitable for isolated synthetic development with its existing deployment limitations. [Phase 2 PR checks](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50426332022) · [PostgreSQL function security](https://www.postgresql.org/docs/17/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY)

The owner explicitly approved the merge. Commit `0db57fc6059e96ce570c9dce8f093a8dc8f237bc` preserved both the prior main tip and reviewed Phase 2 head as its parents. Its tree matched the reviewed head. Main CI passed before creating `phase-3/attendance-engine` from that commit. [Merged Phase 2 PR](https://github.com/IsmaHaa12/presensi-desa-v2/pull/2) · [Main CI](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50448542787)

## Implementation

Commit `9f37236fd9735106ce7fe4722da41b6c82973b33` adds administrator QR issuance and revocation, work schedule and holiday configuration, employee check-in and check-out, and employee-owned history and evidence retrieval. PostgreSQL supplies the timestamp and attendance uses the Asia/Jakarta calendar day. Check-in snapshots the shift and lateness margin. The write transaction takes the employee lock first, verifies the account and session, and records the QR use, event, evidence metadata, retry key, and audit entry together. Each employee can use a valid challenge once, and multiple employees can share it. The existing uniqueness constraints still prevent duplicate attendance across challenges.

The Indonesian browser interface supports camera QR scanning, manual QR entry, selfie capture, confirmation, and history. It keeps an upload and its request key in memory for an identical retry. The evidence path limits and normalizes JPEGs, stages them privately, verifies stored bytes on retrieval, and reconciles aged staged or unreferenced files. The accessibility checks exercised mobile viewport fit, labeled controls and camera permission feedback. [API, policy and private storage guide](attendance.md) · [Database design](database-design.md) · [Threat model](threat-model.md)

## Executed verification

| Check | Windows host | GitHub Actions |
| --- | --- | --- |
| Frozen install, strict engines and peers, TypeScript and production builds | Passed | Passed |
| PostgreSQL integration | 76 passed in 5 files | 76 passed in 5 files |
| Chromium browser tests | 9 passed | 9 passed |
| HTTP smoke checks | 10 passed | 10 passed plus runtime login, logout, and revoked-session replay |
| Dependency audits | Zero advisories across 421 full and 312 production records | Same counts and results |
| Migration and privileges | Additive deploy, repeat deploy and zero drift. Attendance tests used a separate restricted login. | Fresh and repeat deploy, checksums, zero drift, 15 privilege denials and logical restore passed. |
| Secret and image scanning | Vite denied direct file access to the synthetic private storage probe. | Redacted Gitleaks scan found zero leaks. PostgreSQL image scan passed its existing synthetic policy. |

The run preserved the 63 PostgreSQL integration tests, 6 browser tests and 10 smoke checks from Phase 2. The 13 new PostgreSQL tests cover expiry, purpose and revocation, shared QR use, replay, concurrent and idempotent writes, Jakarta date rollover, schedule boundaries and approved leave, disabled employees, malformed evidence, ownership, rollback and orphan reconciliation. The three new browser tests cover QR issue and revocation, synthetic camera scanning, check-in and check-out, lost-response retry, and camera permission denial. The administrator screenshot was taken after revocation. The mobile screenshot shows the receipt and history. [Implementation CI run](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50450459700) · [Screenshots](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50450459700/artifacts/17293959786)

## Database and restore

The existing PostgreSQL 17.12 volume applied only the attendance migration. A repeat deployment found nothing pending. PostgreSQL remained healthy on `127.0.0.1:55432`, and the application schema held zero users, employees, attendance rows, and evidence rows after local verification. The generated fixture schemas were removed.

| Migration | SHA-256 |
| --- | --- |
| `20261218000000_initial` | `7d2c2735e1cb56c3eb6c196ef749426198b2143400bcc8d61aca06b23c3604a9` |
| `20261218220000_authentication` | `7de59302345ac4bc8ed7f6806046f20939e3e81eeebf4822c610d26bb79666ed` |
| `20261219000000_admin_mfa` | `6850af7a5d48c0f28aaccde5ef819c782216e3b6520bd729f1b6875b4c24f3bd` |
| `20261219020000_employee_management` | `f590ba9de8d6dc29801d9c24879d6e0aa3d7836c5d0a1c12c1c252978ca1d9d5` |
| `20261219040000_attendance_engine` | `fccd63b0b67196fc7f184e297ed7d8371cd32fb6d533bda755db22295d34f748` |

The new migration adds the QR-use table and its restrictive foreign keys. The previous four migrations and their checksums were preserved. CI restored a 75,101-byte logical archive and matched the restored schema and data to fingerprint `5f1ce9532456dd42876f750d68438ae442ccd29d2d968e0bcbbb90215b1beaa6`. The database drill covers relational data and evidence metadata. A deployment restore must also recover the corresponding private files. [CI database job](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50450459700/job/155667188070)

## Security findings and limits

The phase adds pinned Sharp 0.35.6 and qr 0.7.2. The Windows runtime loaded libvips 8.18.8. The CI SBOM contains 418 components. Trivy 0.77.0 used its advisory database updated December 18, 2026 at 19:11:35 UTC. The existing PostgreSQL image scan reported 78 records. The existing time-limited synthetic policy covered 34 high or critical records with zero blocking findings. Docker's Kubernetes and CRI mitigations were verified. [Audit artifacts](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50450459700/artifacts/17294273038) · [SBOM and image scan](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50450459700/artifacts/17293874895)

Live QR relay remains possible, and camera acceptance was verified with synthetic streams in Chromium. Production would require native decoder advisory monitoring, device testing, reviewed data retention and access rules, and encrypted backup and restore across the database and private filesystem. Work policy needs stakeholder decisions on early arrival, checkout windows, schedule corrections and holiday ownership. The current implementation supports time-bounded same-day shifts and leaves geolocation disabled. [Stakeholder decisions](attendance.md#stakeholder-decisions)

## Storage

| Drive | Free before implementation | Free after local verification | Change |
| --- | ---: | ---: | ---: |
| C: | 36.286 GiB | 36.079 GiB | −211.51 MiB |
| D: | 131.789 GiB | 131.729 GiB | −61.82 MiB |

These are host-wide snapshots and do not isolate the project's contribution to the C: change. Local installation used `D:\.pnpm-store\v10`. Verification reused the existing Chromium cache and PostgreSQL image. The applicable new Windows packages were estimated below 23 MiB unpacked from registry metadata before installation. GitHub runners handled the browser and scan downloads for CI. The existing PostgreSQL volume and both runtime rollback backup directories were preserved.
