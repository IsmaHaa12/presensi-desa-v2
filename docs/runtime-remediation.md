# Phase 1.5.2 runtime remediation

Verified on 2026-12-18 on `phase-1/foundation`, starting from `74d7a6134a8d4af43219bb832c55ca5f4e8652bb`.

## Phase 1.6 decisions

| Environment | Decision | Basis |
| --- | --- | --- |
| Isolated local development with synthetic data | **GO after report review** | The patched WSL kernel is running and the regression suite passed. The reviewed Go JOSE image-decryption path is disabled in the active containerd configuration. The API, web app, and PostgreSQL are restricted to loopback, and fixtures are synthetic. |
| Development using real credentials or employee data | **NO-GO** | Authentication, authorization, and handling of sensitive data have yet to be implemented and verified. The vendor-bundled dependency finding also remains open. |
| Production deployment | **NO-GO** | The local regression evidence covers the development topology. Production access controls, privacy and retention requirements, operational controls, and the remaining runtime dependency risk require a deployment review. |

## WSL remediation

WSL was updated in place from 2.5.7.0 to Microsoft's stable 3.0.5.0 using the official x64 MSI. The installer matched Microsoft's published SHA-256 `2313efc5873e3f8552f42e77f950fabd913c0289078fa89d2100f3421a525eaa` and carried a valid Microsoft Corporation Authenticode signature. Docker restarted on the running kernel `6.18.58.1-microsoft-standard-WSL2`, replacing `6.6.87.1-microsoft-standard-WSL2`. The Linux CVE record identifies 6.18.22 onward in the 6.18 branch as fixed for CVE-2026-31431. The running kernel is in that fixed range. [Microsoft MSI installation method](https://learn.microsoft.com/en-us/windows/wsl/install#offline-install) · [WSL 3.0.5 release](https://github.com/microsoft/WSL/releases/tag/3.0.5) · [Microsoft kernel release](https://github.com/microsoft/WSL2-Linux-Kernel/releases/tag/linux-msft-wsl-6.18.58.1) · [CVE patch ranges](https://www.cve.org/CVERecord?id=CVE-2026-31431)

The existing WSL distribution registration, Docker volume, PostgreSQL container, and image identity matched the baseline. Both cold Docker WSL disk copies matched their sources by SHA-256. The fresh PostgreSQL logical backup restored successfully in a network-isolated scratch container and produced matching schema, migration history, and data. The earlier Docker data-disk and logical backup also matched their recorded checksums. Both sets of rollback artifacts are retained privately pending approval for removal.

## Go JOSE exposure

Docker Desktop 4.103.0 still runs Engine 29.10.2, containerd 2.4.2, and runc 1.5.3. The running containerd binary embeds Go JOSE 4.1.5, which is affected by CVE-2026-116587. The high-severity denial of service requires a caller to get an untrusted RSA private JWK into the affected parser. In this containerd build, the linked OCI image encryption code reaches Go JOSE through the CRI image-decryption integration. The upstream CRI pull code enables the examined decryption path for the node key model. The corresponding Docker Engine source had no direct imports of Go JOSE, imgcrypt, or ocicrypt. [Go JOSE advisory](https://github.com/go-jose/go-jose/security/advisories/GHSA-mgcc-cww5-fp2q) · [Exact containerd CRI source](https://github.com/containerd/containerd/blob/b7a25261e029d68978bbf290df0a62fc819b3c51/internal/cri/server/images/image_pull.go) · [Exact Docker Engine source](https://github.com/moby/moby/tree/d47b47223495)

The active containerd configuration disables the CRI gRPC plugin. Docker Desktop reported Kubernetes stopped and disabled. Docker uses a Windows named pipe and containerd an internal WSL Unix socket. The checked Docker and Kubernetes TCP ports had no listeners. The PostgreSQL container is unprivileged, mounts only its data volume, and publishes only `127.0.0.1:55432`. The NestJS service exposes health endpoints and the development web server binds to loopback. No route to the affected parser was identified from SIPDES HTTP requests or PostgreSQL traffic. The assessment used source inspection and read-only runtime checks.

Go JOSE 4.1.6 includes the fix, and upstream containerd 2.4.3 carries it. Docker's newest published stable Windows Desktop release at the time of review was 4.103.0. Its running bundle still contained the affected version. Further Docker upgrades require separate approval and should be verified against the installed bundle. [containerd 2.4.3 release](https://github.com/containerd/containerd/releases/tag/v2.4.3) · [Docker Desktop stable release notes](https://docs.docker.com/desktop/release-notes/)

Keep Kubernetes and CRI image decryption disabled for this workspace, restrict Docker pipe access to trusted local operators, and keep the Docker TCP API disabled. Use reviewed local images or trusted image digests, avoid untrusted encrypted image inputs, and use synthetic fixtures. The residual risk is loss of container service availability if a local workload or later configuration exposes the vulnerable parser to untrusted input.

## Final verification

| Check | Result |
| --- | --- |
| Frozen lockfile install with strict peers and engine checks | Passed |
| Strict TypeScript checks and production builds | Passed for contracts, API, and web |
| PostgreSQL integration tests | 18 passed, 0 failed |
| HTTP smoke checks | 10 passed across the production API, Vite dev server, and production preview |
| PostgreSQL readiness and fingerprints | Healthy on PostgreSQL 17.12. Schema and data fingerprints matched the baseline. |
| Prisma migration verification | One applied migration, no drift, and repeat deploy found no pending migrations |
| Full and production-only npm audit | 0 advisories across 355 and 257 reported dependencies, respectively |
| Reviewed runtime advisories | No direct matches for the checked pnpm, containerd, and runc versions. The check confirmed the bundled Go JOSE advisory. |

The schema fingerprint remained `bafff88441e814df2b9a1fe909359e83a57dd6f3ba73850f6d12c96ba7ccf890`. Migration `20261218000000_initial` retained checksum `7d2c2735e1cb56c3eb6c196ef749426198b2143400bcc8d61aca06b23c3604a9`. The database has 13 public tables, zero application users, and zero employees. The local Compose password remains in the ignored development environment file. The credential scan of reachable Git history, staged documentation, and built web assets found no matches for the local password or the common credential patterns checked.
