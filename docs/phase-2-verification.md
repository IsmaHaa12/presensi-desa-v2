# Phase 2 employee management verification

**GO for Phase 3 in isolated development with synthetic data, after Phase 2 review.** Real credentials, real employee data and production deployment remain **NO-GO**. [Draft Phase 2 pull request #2](https://github.com/IsmaHaa12/presensi-desa-v2/pull/2)

## Foundation and implementation

The owner approved merging PR #1 at reviewed head `0d1e332e0695220fe60c728f7cda0b1dd82b43c7`. GitHub recorded merge commit `252ae1dddd8152d4664881035a6d9c66e1ee5ae0` with the previous main tip and the reviewed foundation head as its parents. The merged tree matches the reviewed head. The main gate passed before `phase-2/employee-management` was created from that merge commit. [Merged foundation PR](https://github.com/IsmaHaa12/presensi-desa-v2/pull/1) · [Main CI run](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50423641701)

Implementation commit `09bf031b81b01dbe3fb225465fe34f3e3f506e4e` adds the Indonesian administrator roster and six API endpoints. The interface supports search, status filters, pagination, details, create and edit forms, lifecycle confirmation, and synthetic account provisioning. Its employee response excludes login identifiers and credentials. All employee routes require an MFA-verified administrator session. Mutations recheck that session inside the transaction, compare the employee version, and append an audit event with the authenticated operator and internal employee ID.

Employee creation and login provisioning are separate. The database permits one optional employee-role account link. Existing account triggers revoke active sessions when a linked employee is deactivated. A reactivated account must authenticate again. The SQL runtime role has column-level employee grants and execution of a scoped account function. The first local role test exposed Prisma's default insert of server-owned fields. Creation now inserts only the identifier, name and position, leaving status, timestamps and version to PostgreSQL defaults and the trigger. [API and privilege matrix](employees.md) · [Database design](database-design.md) · [Threat model](threat-model.md)

## Executed checks

| Check | Windows development host | Phase 2 GitHub Actions |
| --- | --- | --- |
| Frozen install, strict engine and peer checks, TypeScript and production builds | Passed | Passed |
| PostgreSQL integration | 63 passed in 4 files | 63 passed in 4 files |
| Playwright Chromium | 6 passed | 6 passed |
| HTTP smoke checks | 10 passed | 10 passed plus runtime-role login, session read, logout and revoked-session replay |
| Dependency audit | Zero advisories in 390 full and 280 production dependency records | Same counts and results |
| Secrets and image scanning | Foundation Docker mitigations verified | Gitleaks found zero leaks. Trivy and the reviewed image policy passed. |
| Workflow syntax | Actionlint and Bash syntax checks passed | Both jobs executed successfully |

The original 51 integration tests, 4 browser tests and 10 HTTP checks ran. The 12 new integration tests use a separate PostgreSQL login with the runtime grants. They exercise pagination and literal search, role isolation, input validation, mass assignment, CSRF, concurrent writes and provisioning, session revocation, historical references and rollback on audit failure. Privilege assertions also cover rejected account insertion, active-state changes, direct link or version changes and employee deletion. The two new Chromium scenarios verify the administrator workflow and mobile labels, viewport fit, keyboard dismissal and focus restoration. [Implementation CI run](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50425971617) · [Build and database job](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50425971617/job/155587518189)

The browser captured the desktop and mobile roster using synthetic fixtures. The screenshot archive contains `pegawai-desktop.png` and `pegawai-mobile.png`. [Chromium screenshots](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50425971617/artifacts/17283907802)

## Migration and data integrity

The new additive migration is `20261219020000_employee_management`, SHA-256 `f590ba9de8d6dc29801d9c24879d6e0aa3d7836c5d0a1c12c1c252978ca1d9d5`. It added the employee identifier, version, supporting constraints and index, and allowed an employee record to exist without a login. A disposable upgrade fixture started from the three foundation migrations, seeded a legacy employee with an account, attendance and audit record, and verified the code and version backfill with all three references intact.

Local PostgreSQL 17.12 applied the new migration on the existing volume. A second deployment found no pending migrations. Prisma reported zero drift, and the three foundation checksums still matched. Local public user, employee and session counts were zero after verification. The temporary test and upgrade schemas were cleaned up.

CI applied the four migrations on a disposable database, repeated deployment, matched migration history to source checksums and reported zero drift. The separate runtime login passed the expected 11 privilege denials. A 61,872-byte logical backup restored to a fresh database with matching schema and data. The verification dump SHA-256 was `2eca4d1dee336d6d55bac5efc1cf8ded6c3a7806c1a6f5f8a142f1defe39a46c`. [CI migration and restore evidence](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50425971617/job/155587518189)

## Security and deployment limits

The frozen lockfile resolved the foundation dependency set. The CI SBOM contains 387 components. Trivy 0.77.0 used the advisory database updated December 18, 2026 at 19:11:35 UTC. The PostgreSQL image scan contains 78 records. The existing digest-scoped review covered 34 high or critical records with zero blocking findings and retains its January 19, 2027 UTC expiry. Docker Desktop Kubernetes remained disabled, CRI remained disabled in the active containerd configuration, and PostgreSQL remained on loopback. [Dependency audits](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50425971617/artifacts/17283773379) · [SBOM and scan results](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50425971617/artifacts/17284085880)

Production review still needs to validate HTTPS ingress and log redaction for employee search parameters, secure credential handoff and reset, protected off-system audit and restore procedures, and a reviewed deployment image. Stakeholder decisions include identifier policy, lifecycle and retention rules, and any supervisor access scope. The current model grants roster access across the single village to MFA-verified administrators. [Stakeholder decisions](employees.md#stakeholder-decisions) · [Foundation security findings](foundation-verification.md#dependencies-and-image-findings)

## Storage

| Drive | Free before implementation | Free after local verification | Change |
| --- | ---: | ---: | ---: |
| C: | 37.074 GiB | 37.444 GiB | +378.73 MiB |
| D: | 132.008 GiB | 132.018 GiB | +11.00 MiB |

These are host-wide snapshots. The build reused `D:\.pnpm-store\v10` and the installed Playwright Chromium 1260 cache. GitHub runners fetched their own browser and scanner data. The local PostgreSQL volume and both runtime rollback backup directories were preserved.
