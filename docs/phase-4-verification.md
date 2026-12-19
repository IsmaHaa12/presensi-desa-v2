# Phase 4 leave management verification

**Phase 5 is a conditional GO for isolated synthetic development after architecture review.** Real employee records, real credentials and production deployment remain NO-GO.

## Reviewed baseline

PR #3 merged with explicit owner approval at `b30091965fcd292b1b37964196499e2fce0ece38`. Its parents are the previous main tip `0db57fc6059e96ce570c9dce8f093a8dc8f237bc` and the reviewed Phase 3 head `54ae30991a1cfafb796b222766bdc340654b7537`. The merge tree matched the reviewed head. Both jobs on main succeeded before the Phase 4 branch was created. [Merged PR #3](https://github.com/IsmaHaa12/presensi-desa-v2/pull/3) · [Main CI](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50452081228)

[Draft Phase 4 PR #4](https://github.com/IsmaHaa12/presensi-desa-v2/pull/4)

## Implementation and review

Implementation commit `be738f2ceaa4d2cf9cfc0fced7ecc8787215960d` adds employee-owned leave requests and history, the MFA administrator decision queue, and private decision feedback. Both interfaces use Indonesian labels and shared Zod contracts. The employee lock serializes attendance and leave approval. PostgreSQL enforces non-overlapping approved intervals. Each decision records its actor in the same transaction. A revocation preserves the original approval and former workdays, and exposes the correction reason only in authorized detail. [API and permission matrix](leave.md) · [Database design](database-design.md) · [Threat model](threat-model.md)

Local testing found two issues in the new paths. The original detail projection required an extra database column. It now selects only the granted leave-day columns. Chromium also exposed unreliable keyboard focus after dismissing a detail dialog. Closing it now restores focus to the initiating button. The final suites covered both fixes.

## Executed gates

| Gate | Windows host | GitHub Actions |
| --- | --- | --- |
| Installation and build | Offline frozen install, strict engines and peers, TypeScript, production builds | Pinned Node and pnpm, frozen install, strict TypeScript, production builds |
| PostgreSQL integration | 86 passed in 5 files | 86 passed |
| Chromium | 11 passed | 11 passed |
| HTTP smoke | 10 passed on loopback | 10 passed, plus a restricted-login leave submission and session replay check |
| Migrations | Additive deployment, repeat deployment, matching checksums for six migrations, zero drift | Fresh deployment, repeat deployment, checksum comparison and zero drift |
| Security | Both dependency audits reported zero known advisories. Runtime denial tests passed. | Full and production audits, 20 SQL privilege denials, Gitleaks, SBOM and image gate passed. |

The 10 new PostgreSQL cases and two new browser workflows extend all 76 integration, nine Chromium and ten HTTP smoke checks from Phase 3. The tests cover calendar boundaries, decision races, concurrent attendance, rollback, unauthorized or self-decisions, inactive employees, revoked-day preservation and access to private reasons. Mobile Chromium exercised filing, viewing decisions, keyboard dismissal and cancellation. Desktop Chromium exercised filtering, private detail and confirmed approval. [Implementation CI](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50477411889)

The reviewed screenshots show the desktop confirmation and the employee’s approved request on a 390-pixel-wide viewport. CI retains these artifacts for 14 days. [Screenshots](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50477411889/artifacts/17305242524) · [Dependency audits](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50477411889/artifacts/17304938831)

## Database, storage and residual risks

Migration `20261219060000_leave_management` has SHA-256 `de73fb9a4ba690f0327de5b672a6a776d43c3faa0182cf2641a44612227499b2`. The five earlier migration files matched their recorded checksums. After local verification the public schema contained zero users, employees, attendance records and leave requests. Zero generated test schemas remained. Testing exercised separate generated runtime logins. The local developer configuration can still use the schema owner. Deployment must configure an actual separate runtime login.

The local 67,274-byte custom archive restored into a temporary database in the existing container. A byte-for-byte logical dump comparison matched fingerprint `e3490ad4d15899da83e8883033544b641e63b8e7fa9ed2f50d668fd0368b9359`. CI restored an 87,050-byte archive, including the synthetic request submitted through the runtime login and its audit event. The restored schema and data matched fingerprint `802fcba5832728ee6389fe2ef7bee643c189b50907049b6f3b330882ebbc19aa`. [CI database and restore log](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50477411889/job/155751807211)

| Drive | Free before implementation | Free after local verification | Change |
| --- | ---: | ---: | ---: |
| C: | 38,845,378,560 bytes | 38,322,184,192 bytes | −498.96 MiB |
| D: | 141,438,828,544 bytes | 141,487,804,416 bytes | +46.71 MiB |

These whole-drive readings span the interrupted session. They cannot attribute the change to SIPDES. Installation used the existing D: pnpm store offline. The host reused its Chromium cache, PostgreSQL container and volume. Both rollback backup directories remain present. No dependency, image-policy, global configuration or host-tool update was needed.

Trivy 0.77.0 used advisory data updated December 19, 2026 at 07:05 UTC. The repository scan found zero leaks and the SBOM contained 418 components. The PostgreSQL image had 78 findings, including one critical and 33 high. The existing synthetic exception covered 34 with zero blocking findings and expires January 19, 2027 UTC. Kubernetes remains disabled, the running containerd configuration disables CRI, and the Docker endpoint is a Windows named pipe. [Supply-chain evidence](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50477411889/artifacts/17305836578)

Before expanding access, stakeholders must settle approval authority, correction and submission windows, retroactive calendar changes, privacy and retention. Free text depends on operators following the instruction to omit medical information. Physical mobile devices, deployment-level identity isolation and coordinated restore of private photos and the database remain outside the verified scope.
