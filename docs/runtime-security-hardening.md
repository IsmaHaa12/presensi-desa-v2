# Phase 1.5.1 runtime security report

Verified on 2026-12-18 on `phase-1/foundation`, starting from `46435f73143e4451e4c35796c74e5466068aa5a2`.

**Phase 1.6 decision — NO-GO.** The approved updates and regression checks passed. The running WSL kernel and a dependency bundled in Docker Desktop still have open security findings. Review those findings and the vendor patch paths before beginning authentication.

## Installed runtimes

| Component | Before | Verified after |
| --- | --- | --- |
| Node.js | 22.13.1 | 22.24.0 at `C:\Program Files\nodejs\node.exe` |
| pnpm launcher | 10.12.1 installed | 10.34.10 at `%APPDATA%\npm\pnpm.cmd` |
| Docker Desktop | 4.42.0, build 195023 | 4.103.0, build 249122 at `C:\Program Files\Docker\Docker\Docker Desktop.exe` |
| Docker Engine | 28.2.2 | 29.10.2 via `C:\Program Files\Docker\Docker\resources\bin\docker.exe` |
| containerd | 1.7.27 | 2.4.2 |
| runc | 1.2.5 | 1.5.3 |
| Docker Compose | 2.36.2-desktop.1 | 5.8.1 |
| WSL and running kernel | 2.5.7.0 and 6.6.87.1 | 2.5.7.0 and 6.6.87.1 |

The Node MSI matched its published SHA-256, signed OpenPGP release manifest, and OpenJS Foundation Authenticode signature. The pnpm tarball passed npm's SHA-512 integrity and ECDSA registry-signature checks. The Docker installer matched the published SHA-256 and Docker Inc Authenticode signature. Rollback installers and their verification receipts are stored privately. The workspace now requires Node 22.24.0 or later in the 22.x line. The pnpm pin and lockfile are unchanged. [Node security release](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases) · [Node release verification](https://github.com/nodejs/node#verifying-binaries) · [npm registry signatures](https://docs.npmjs.com/about-registry-signatures/) · [Docker Desktop release notes](https://docs.docker.com/desktop/release-notes/#41030)

The installers changed the serialized machine and user `Path` values. Their path entries matched the baseline. The original values and registry types were restored, and all 28 persisted environment variables matched the baseline hashes. Node, pnpm, and Docker still resolved through their original executable paths.

## Database and rollback

The original PostgreSQL 17.12 container and named volume `sipdes-v2_sipdes_pgdata` returned healthy on `127.0.0.1:55432`. The Docker volume and WSL distribution inventories matched the baseline. The PostgreSQL schema and data fingerprints matched before and after maintenance, including after the tests. The database contains 13 public tables, zero users, and zero employees. The applied migration `20261218000000_initial` kept SHA-256 `7d2c2735e1cb56c3eb6c196ef749426198b2143400bcc8d61aca06b23c3604a9`.

The private PostgreSQL logical backup passed archive validation and a full restore on the original image in an isolated, temporary container. The primary Docker WSL data disk copy matched the stopped source disk by SHA-256. Docker's optional system-disk copy was unavailable because that file remained locked. The primary data disk, logical dump, Docker settings, versioned installers, and verification records are retained pending explicit removal approval. Recovery uses the verified prior installers and the saved data disk at the original WSL storage location with Docker Desktop stopped. [Docker backup and restore procedure](https://docs.docker.com/desktop/settings-and-maintenance/backup-and-restore/#if-docker-desktop-fails-to-start-or-you-want-to-back-up-the-whole-docker-desktop-vm)

## Regression results

| Check | Result |
| --- | --- |
| Frozen lockfile installation with strict peer and engine checks | Passed |
| Strict TypeScript checks and production builds | Passed for contracts, API, and web |
| PostgreSQL integration suite | 18 passed, 0 failed |
| HTTP smoke checks on the API, dev server, and production preview | 10 passed |
| PostgreSQL logical backup restore | Passed with matching schema, data, and migration history |
| Prisma migration status, drift check, and repeat deploy | Current, no drift, no pending migrations |
| Full and production-only npm advisory audits | 0 advisories across 355 and 257 reported dependencies, respectively |

## Remaining security findings

- **CVE-2026-31431 — WSL Linux kernel.** Docker uses the Microsoft WSL 6.6.87.1 kernel built in April 2025. The running kernel configuration has the affected cryptographic interface available as a module. The upstream 6.6 branch received the fix in 6.6.137. A supported WSL kernel update with the fix requires a separate approval and compatibility check. [Microsoft advisory](https://www.microsoft.com/en-us/security/blog/2026/05/01/cve-2026-31431-copy-fail-vulnerability-enables-linux-root-privilege-escalation/) · [Linux kernel CVE record](https://www.cve.org/CVERecord?id=CVE-2026-31431)
- **CVE-2026-116587 — Docker Desktop's bundled Go JOSE.** The running containerd 2.4.2 binary reports `github.com/go-jose/go-jose/v4@v4.1.5`. The maintainer patched this high-severity issue in 4.1.6. Reachability in the SIPDES Compose configuration was unverified. Use a vendor-supported Docker Desktop bundle that carries the fix. [Go JOSE advisory](https://github.com/go-jose/go-jose/security/advisories/GHSA-mgcc-cww5-fp2q) · [containerd 2.4.3 release](https://github.com/containerd/containerd/releases/tag/v2.4.3)

The upstream checks found no direct reviewed advisories matching pnpm 10.34.10, containerd 2.4.2, or runc 1.5.3. The bundled dependency check identified the Go JOSE finding separately. Windows servicing and a complete container image package audit remain outside this report's verification scope.

## Storage

| Measurement | Before | After |
| --- | ---: | ---: |
| Free space on `C:` | 51.96 GiB | 46.72 GiB |
| Free space on `D:` | 131.03 GiB | 131.29 GiB |
| Node.js installation | 91.80 MiB | 94.58 MiB |
| pnpm installation | 18.16 MiB | 19.09 MiB |
| Docker Desktop installation | 2.66 GiB | 3.27 GiB |
| Active Docker data disk file | 1.77 GiB | 3.16 GiB |
| PostgreSQL database | 8.58 MiB | 8.63 MiB |
| PostgreSQL volume | 63.56 MiB | 63.61 MiB |

The private maintenance directory occupies 2.95 GiB. It includes the 1.75 GiB verified Docker disk copy and the 36 KiB logical backup.
