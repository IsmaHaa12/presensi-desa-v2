# Phase 1.8 foundation verification

**GO for Phase 2 Employee Management in isolated local development with synthetic data, after final foundation review.** Real credentials, real employee data, and production deployment remain **NO-GO**. The review pull request targets main and is open as a draft. [Draft pull request #1](https://github.com/IsmaHaa12/presensi-desa-v2/pull/1)

## Changes and scope

The preflight confirmed a clean, synchronized `phase-1/foundation` at `c07fb58e7cb133e20ce4ce1628292bbcbc16fda8`. Review covered the modular monolith, authentication, authorization, administrator MFA, database constraints, and runtime threat model. API startup now rejects use of the same decoded key for MFA encryption and CSRF signing. The new test verifies the configuration failure. The database design status was updated to reflect the applied foundation schema and distinguish future business rules.

The branch adds two least-privilege GitHub Actions jobs, a reusable local HTTP smoke script, and disposable test, privilege, and restore procedures. Workflow and review policy changes are described in the [CI guide and control matrix](ci.md) and [threat model](threat-model.md).

| Implementation commit | Work |
| --- | --- |
| `cef2dc737082b5a0054be9ec938a19a424397068` | CI gate, HTTP smoke script, migration and backup verification, and key-separation regression |
| `7628a315d63ac1dfa419d3eab26da9f010e072b6` | Non-root CI database startup and a digest-scoped, expiring assessment of image findings |

## Executed verification

| Check | Windows development host | GitHub Actions |
| --- | --- | --- |
| Frozen install with strict engines and peers, TypeScript checks and production builds | Passed | Passed |
| PostgreSQL integration | 51 passed in 3 files, including the original 50 | 51 passed in 3 files |
| Playwright Chromium | 4 passed using the existing browser | 4 passed |
| HTTP smoke | 10 passed | 10 passed plus a separate restricted-role login, current-user, logout and replay flow |
| Full and production dependency audits | Zero advisories across 390 and 280 dependency records | Same counts and results |
| Workflow syntax and Git history | Actionlint 1.7.12 and Bash syntax checks passed. Gitleaks 8.30.1 reported zero leaks in reachable history and the local implementation candidate. | Redacted Gitleaks 8.30.1 scan passed |
| Migration and restore | Three tracked migrations applied before this phase, schema up to date, and no Prisma drift | Fresh and repeat deployment, checksum matching, role boundary checks, and logical restore passed |

The [passing foundation run](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50422060510) tested commit `7628a315d63ac1dfa419d3eab26da9f010e072b6`. The [initial run](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50421601112) passed the build, regression, and restore job and failed the original severity-only image gate. That run prompted verification of the upstream startup code and the narrower synthetic CI review.

## Database evidence

Both environments used PostgreSQL 17.12. The local container remained healthy at `127.0.0.1:55432` on the existing volume. The local database held zero users, employees, sessions, enrolled MFA records, and leftover test schemas. Its measured size was 10,114,739 bytes. The three existing migrations retain their checksums and history.

| Applied migration | SHA-256 |
| --- | --- |
| `20261218000000_initial` | `7d2c2735e1cb56c3eb6c196ef749426198b2143400bcc8d61aca06b23c3604a9` |
| `20261218220000_authentication` | `7de59302345ac4bc8ed7f6806046f20939e3e81eeebf4822c610d26bb79666ed` |
| `20261219000000_admin_mfa` | `6850af7a5d48c0f28aaccde5ef819c782216e3b6520bd729f1b6875b4c24f3bd` |

CI checked seven SQLSTATE 42501 denials through an independent runtime login and exercised a working authentication transaction path through the built API. The 55,455-byte logical archive restored into a fresh database on the disposable server. The source and restored dumps matched byte for byte across schema, table data, sequence state, and object grants. The SHA-256 over the comparison dump was `90c7ec2a3c30a8aafb30ffa89f6b5d7b667a32fa8e839523cf76a5503c1222ed`. Migration records also matched. The drill used preexisting cluster roles and runner-generated synthetic data. [Database verification job](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50422060510/job/155574557317)

## Dependencies and image findings

Node.js 22.24.0 and pnpm 10.34.10 ran locally and in CI. The existing lockfile retains TypeScript 5.9.3, NestJS 11.2.14, Prisma 7.10.1, React 19.3.1, Vite 8.4.4, Zod 4.6.7, Otplib 13.6.0, Argon2 bindings 2.2.2, Vitest 4.1.12, and Playwright 1.66.1. No application dependency changes were needed. The audit included direct and transitive dependencies in both scopes. The CycloneDX inventory contains 387 components including build and test dependencies. [Dependency audit artifacts](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50422060510/artifacts/17282236327) · [SBOM and scan artifacts](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50422060510/artifacts/17281263575)

Trivy 0.77.0 scanned the exact Linux amd64 manifest used for testing, `sha256:a14efa697bb582f59212a4f2005ba9429e8d5d1211c0473420c5355b81413006`, from the official PostgreSQL multi-platform index `sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`. The advisory database was updated **2026-12-18 19:11:35 UTC**. The full image scan reported **78 records** across 1 critical, 33 high, 37 medium and 7 low. [Image scan job](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50422060510/job/155574557000)

- The critical and 30 high Go standard-library records match the build version embedded in `gosu` 1.20. CI starts the database as UID 70, which skips the root-only invocation of the helper. It drops all capabilities, prevents additional privileges and verifies the absence of external initialization scripts. The existing local server runs as PostgreSQL after the official startup path drops privileges. Keep image startup and inputs under trusted operator control. [Image entrypoint](https://github.com/docker-library/postgres/blob/5f4fd2610c1a678ef1bc7ec2962e39f32d895387/docker-entrypoint.sh) · [Gosu security policy](https://github.com/tianon/gosu/security)
- Three high records are instances of CVE-2026-124747 against BusyBox packages derived from the same source. The advisory affects the FTP resume behavior of `wget`. The CI workload starts PostgreSQL and runs SQL and local PostgreSQL utilities. It supplies no FTP downloads or untrusted init files. The installed BusyBox release is older than the Alpine fixed package revision. [Alpine advisory data](https://osv.dev/vulnerability/ALPINE-CVE-2026-124747) · [Red Hat vulnerability analysis](https://access.redhat.com/security/cve/cve-2026-124747)
- The synthetic CI policy recorded all 34 high or critical records as reviewed, with zero blocking findings. The review expires on 2027-01-19 UTC and covers only the recorded digest, versions, packages and advisories. The unfiltered image report retains all severities. [Synthetic CI policy](../.github/postgres-ci-image-review.json)

## Local storage and runtime

| Drive | Free before | Free after verification | Change in free space |
| --- | ---: | ---: | ---: |
| C: | 37.947 GiB | 37.904 GiB | −43.40 MiB |
| D: | 132.009 GiB | 132.008 GiB | −1.41 MiB |

The drive figures are host-wide snapshots. The installation reused `D:\.pnpm-store\v10` and the existing Playwright Chromium 1260 cache. Local verification downloaded small temporary Gitleaks and actionlint release tools. The image and vulnerability database were fetched by GitHub runners. The existing PostgreSQL volume, Docker storage, and Phase 1.5.1 and 1.5.2 rollback backups were preserved.

Docker Desktop 4.103.0 and Docker Engine 29.10.2 remained in use with WSL kernel `6.18.58.1-microsoft-standard-WSL2`. The active containerd configuration disabled CRI, Kubernetes was stopped and disabled, and the Engine endpoint used a Windows named pipe. The Go JOSE dependency finding remains subject to the previously reviewed mitigation. Git history contains the example environment file. The secret scanner reported zero leaks and fixtures were synthetic. [Runtime remediation](runtime-remediation.md)

## Deployment limitations

The draft PR and CI evidence cover the approved synthetic topology. Deployment additionally needs a reviewed patched image and runtime, production ingress and authorization checks, an independently provisioned database role and secret infrastructure, recovery and key rotation procedures, and an encrypted off-runner backup restore exercise. Audit integrity and retention decisions and employee data handling require stakeholder review. Repository branch protection and mandatory status checks require repository governance review. [Security control matrix](ci.md#security-control-matrix)
