# Foundation gate

The [Foundation gate workflow](../.github/workflows/foundation.yml) runs on pushes to the foundation, employee management, attendance and main branches, and on pull requests targeting main. It uses GitHub-hosted Ubuntu 24.04 runners with bounded job lifetimes and cancellation for superseded runs on the same ref. The workflow tests and scans source. A release or deployment requires its own review.

## Reproducing verification

Build with Node.js 22.24.0 and pnpm 10.34.10 using the commands in the [README](../README.md). The gate uses the committed lockfile with frozen installation, strict engine checks, and strict peer dependency checks. It builds the three packages, runs the PostgreSQL and Chromium suites, and checks ten endpoints or assets through the built API, Vite preview and Vite development server. Local smoke checks use the existing loopback database connection and only read database readiness. CI also runs a separate synthetic login, current-user request, logout, and revoked-session replay as the restricted database runtime login.

The workflow checks out the tested revision with a read-only contents token and disables credential persistence. It uses pull request events without injecting repository secrets. Official GitHub actions are pinned to reviewed release commits. Tools and scanning databases are downloaded on the ephemeral runners. Review pin updates against their upstream release and keep the image reference shared by the tests and scanner. [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use)

## Database verification

CI starts the Linux amd64 PostgreSQL Official Image by manifest digest, with data on a runner-local temporary filesystem and a loopback-only published port. The container starts as UID 70 with all capabilities dropped, privilege escalation disabled, and no external initialization scripts. The initial test owner creates the database and applies all Prisma migrations twice. The gate compares the complete applied migration history against SHA-256 hashes of the checked-in SQL, checks migration status, and runs Prisma drift detection. The integration suite still exercises custom SQL constraints and its own isolated test schemas.

CI creates a separate login without superuser, role creation, database creation, replication or row-security bypass privileges. It revokes PUBLIC connect and temporary table privileges on the source database and PUBLIC access to the application schema, grants explicit connect, and applies the checked-in table and sequence grants. It connects as the runtime login and checks successful account locking alongside explicit SQLSTATE 42501 denials for schema and temporary DDL, employee reads, migration history reads, credential changes and audit log access. The built API then uses that login against the same database.

The restore check creates one custom-format logical archive after the runtime-role smoke check, restores it in a single transaction into a fresh database, and verifies migration checksums and a byte-identical comparison of the logical schema and data. Only the archive size and fingerprint are printed. The archive and comparison copies are removed from the disposable runner. The source and restored databases share an ephemeral cluster, so cluster-level roles already exist. A deployment restore procedure must separately provision roles and database-level access, restore with compatible PostgreSQL, run these checks, and prove that separately protected MFA keys are available. Backup encryption, retention and recovery objectives require deployment review. [PostgreSQL pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) · [PostgreSQL pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html)

## Reading the evidence

- The build job logs show migrations, test totals, denial results and the restore fingerprint. The **dependency-audits** artifact contains JSON from the full and production pnpm advisory checks. A registry error or nonzero audit result fails the job.
- Gitleaks scans reachable Git history and redacts findings. Review a finding in a controlled environment without copying its secret into issue text, comments or logs. [Gitleaks v8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1)
- The **supply-chain** artifact contains a CycloneDX application SBOM including development dependencies, the complete PostgreSQL image vulnerability report, the scanner version and advisory database timestamp, and the blocking and reviewed findings for synthetic CI. HIGH and CRITICAL findings block the job unless they match the exact advisory, component, installed version and digest in the time-limited review. Deployment retains its own security gate. [Trivy v0.77.0](https://github.com/aquasecurity/trivy/releases/tag/v0.77.0) · [Synthetic CI image review](../.github/postgres-ci-image-review.json)
- Artifacts are retained for 14 days. Database dumps, environment files, and session or authentication secrets are excluded.
- The **employee-interface-screenshots** artifact contains desktop and mobile Chromium screenshots produced after the browser reaches the synthetic employee roster.
- The **attendance-interface-screenshots** artifact contains the administrator QR screen after revocation and the mobile employee attendance history. Chromium tests use simulated camera streams with synthetic frames.

- The **leave-interface-screenshots** artifact contains the desktop approval confirmation and mobile history from the Chromium workflow. The runtime login smoke submits a synthetic leave request. After restore, CI checks the pending request and its creation audit event, then compares the source and restored logical dumps.

- The **workspace-interface-screenshots** artifact contains the synthetic administrator dashboard and mobile attendance workspace. Chromium also verifies installability, cache isolation, logout and the waiting worker lifecycle.

## Security control matrix

| Control | Gate evidence | Remaining review |
| --- | --- | --- |
| Identity, session and MFA | PostgreSQL and Chromium coverage of account state, replay, rotation, recovery, CSRF, and throttling. Startup rejects reuse of a configured CSRF secret as the MFA encryption key. | Validate ingress rate limiting, HTTPS configuration, security key delivery, and administrator recovery. |
| Authorization and data boundaries | Role tests, denied operations through a separate database login, and runtime-role authentication smoke. | Design employee-object authorization and data retention before using real records. |
| Employee lifecycle and provisioning | Employee API scenarios run through a separate database login with the checked-in grants. Version and uniqueness races, session revocation, audit rollback, restricted database operations and the responsive browser workflow are tested. | Approve roster access, credential handoff, identifier policy and retention before admitting real records. |
| Attendance integrity and evidence privacy | PostgreSQL tests exercise challenge expiry, replay, transactional retries, owner-only evidence reads, and cleanup. Chromium uses a simulated camera for QR and JPEG capture. The runtime grants protect existing attendance timestamps, QR digests, and evidence from edits or deletion. | Verify rollout with actual mobile devices and a coordinated photo and database backup plan before deployment. |
| Leave decisions and privacy | Owner-only history and notes, MFA administrator decisions, self-approval denial, attendance and approval races, audit rollback, and explicit denials of direct SQL writes and note reads. | Confirm correction authority, retention, calendar ownership and historical reporting policy. |
| HTTP hardening | Cache and frame-policy assertions, sanitized errors and production cookie attributes. | Validate headers and caching through the selected HTTPS edge. |
| Database durability and least privilege | Fresh and repeat migration, checksum and drift checks, constrained login, logical backup and restore with synthetic data. | Drill restore against the actual deployment topology with its grants, backup encryption and key access. |
| Dependency and image integrity | Frozen pnpm lockfile, SHA-pinned actions, checksum-pinned scanners, CycloneDX inventory, dependency advisories and digest-pinned image scan with a time-limited review for isolated CI. | Review new advisories and update pins through review. Configure repository rules to require both checks. |
| Secret and audit handling | Git history scan, credential-free CI artifacts, API redaction tests and denial of audit mutation by the runtime role. | Decide audit retention, access and immutable external export with stakeholders. |
| Local host isolation | Loopback services and existing Docker Desktop and WSL mitigations. | Preserve the rollback backups and revisit the Go JOSE exposure when approving a runtime change. |
