# Phase 1.7 security baseline

The scope is isolated loopback development with synthetic accounts. The branch baseline was `08c07043bdc1540ba83519fa3fbbd1b4158d5ed7`. Authentication remains in the NestJS modular monolith and uses PostgreSQL for state.

## Administrator MFA

An administrator password opens a five-minute pending challenge in a separate HttpOnly, SameSite Strict cookie. The challenge has a server-side digest and no session permission. Enrollment additionally requires a short-lived operator grant. Verification requires a TOTP or an unused recovery code after setup. A completed MFA operation consumes the challenge and rotates the session. An older administrator session without an MFA marker cannot authorize an administrator request. Role, active state, or password changes invalidate pending challenges and revoke previous sessions.

For local setup, provide `AUTH_MFA_KEY` as 32 random bytes encoded in unpadded base64url in the API process environment. Keep the same key for accounts that survive a restart. Only use a freshly generated disposable key for an empty synthetic environment. This PowerShell example sets a key for the current terminal.

```powershell
$env:AUTH_MFA_KEY = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
```

Create a synthetic administrator using the [authentication guide](authentication.md), then provision an independently generated 32-byte base64url grant through the hidden prompt.

```powershell
pnpm.cmd --filter @sipdes/api auth:bootstrap --confirm-local-synthetic mfa-grant synthetic-admin
```

Enter the grant during browser sign-in within 15 minutes. Add the displayed base32 key manually to a TOTP authenticator and submit the six-digit code. The implementation uses the maintained otplib library with a 30-second period and one adjacent step in either direction. PostgreSQL records the greatest accepted step. Completion, verification, and recovery spending serialize on the administrator row. The grant is consumed when the key is delivered. If the challenge expires before setup completes, issue a fresh grant.

Store the eight recovery codes separately from the authenticator. The enrollment response shows them once. Each is independently random, equivalent to 128 bits of entropy, and stored as a SHA-256 digest. A recovery code works once after successful password verification. To replace the factor, sign in and revoke MFA using the current password and a fresh TOTP or **another** unused recovery code. This ends all sessions and invalidates old codes and challenges. A trusted local operator can then provision a new grant. Lost factors and exhausted recovery codes require operator identity verification. The synthetic CLI can provision a new synthetic account. Production identity verification, dual-control recovery, and escalation need approval before deployment. [OWASP MFA guidance](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html)

TOTP seeds and pending setup seeds use AES-256-GCM with random nonces and account-bound authenticated data. Keep the independent MFA key in a deployment secret manager with restricted access and recoverable key backups. Key rotation requires a reviewed reencryption or re-enrollment procedure. Passwords, TOTP secrets, challenges, grants, and recovery codes are excluded from audit events and error bodies.

## Security control matrix

| Control | Phase 1.7 behavior | Verification |
| --- | --- | --- |
| Default authorization | Authenticated requests require handler permissions. Administrators need a completed MFA session. Supervisors and employees cannot revoke administrator MFA. | PostgreSQL and Chromium tests |
| Password enumeration and exhaustion | Invalid, unknown, and disabled accounts share a response. The dummy hash matches the stored profile. Eight password checks can be admitted per process. | Generic error tests, concurrent KDF limit, and benchmark |
| Network and account throttling | Atomic PostgreSQL limits remain five attempts per username and 60 per socket peer per minute. MFA adds five attempts per administrator per minute and five per challenge. Forwarded IP headers remain untrusted. | Concurrent login and MFA tests |
| CSRF and token handling | Exact same-origin proof binds to both the session and the pending MFA cookie. Production cookies carry Secure and the host-only prefix. Session and challenge tokens are digested at rest. | CSRF, fixation, expiration, rotation, and replay tests |
| Browser protections | The built page allows only same-origin script, style, connections and assets. Preview and API headers deny framing. The API returns no-store, nosniff, same-origin resource policy, restricted permissions, and generic unexpected errors. Production API responses include HSTS. | Chromium, header, oversized body, and error redaction tests |
| Audit and database boundary | Controlled action names and bounded metadata. Runtime grants append audit rows while preventing audit reads beyond IDs, deletes, credential changes, and DDL. | PostgreSQL permission and leak tests |

The API accepts JSON bodies up to 8 KiB and validates authentication inputs with strict shared schemas. The application leaves CORS disabled and the development servers on loopback. The development Vite server uses the tooling headers it needs for hot reload. The built page has a restrictive CSP. The production edge must apply frame denial and transport headers to the entire site. [OWASP CSP](https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html) · [OWASP authentication guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)

Known bad and unknown account checks run the same Argon2id profile. Lookup paths, scheduling and rate history can still differ in measured latency. Saturation rejects new KDF work before queueing. Behind a reverse proxy the application sees the shared peer. Validate the production ingress and its rate controls before untrusted use. Audit storage is separate from session and throttle cleanup. Stakeholders still need to approve audit access, retention, export, backup retention and deletion rules. Database owners retain administrative powers and an external integrity-protected audit sink remains a deployment requirement. [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)

## Database and container

Run migrations with the owner connection through `MIGRATION_DATABASE_URL`. Configure the API's `DATABASE_URL` with a different login that inherits only the [runtime grant script](../apps/api/prisma/runtime-grants.sql). The owner creates the target role and supplies `app_schema` and `runtime_role` to psql. The script is additive and expects a role without preexisting broad privileges. PostgreSQL requires an UPDATE privilege for the account row lock, so the runtime receives it only on `users.updated_at`. Bootstrap uses the local development owner. The current Compose default remains suitable for the isolated synthetic environment. [PostgreSQL privileges](https://www.postgresql.org/docs/17/ddl-priv.html)

The PostgreSQL 17.12 service uses the Docker Official Image on Alpine 3.25.1. The inspected digest is `sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`. The service is unprivileged, its server process runs as UID 70, and only its data volume is mounted. Its published port is `127.0.0.1:55432`. Kubernetes and the containerd CRI plugin remain disabled for the earlier Go JOSE finding. A reviewed digest and vulnerability scan of the deployment image remain release tasks. [Docker Official PostgreSQL image](https://hub.docker.com/_/postgres) · [PostgreSQL release policy](https://www.postgresql.org/support/versioning/) · [Runtime remediation](runtime-remediation.md)

## Verification and storage

| Check | Result |
| --- | --- |
| Frozen lockfile install, strict type checking and production builds | Passed |
| PostgreSQL integration | 50 passed, including the 38 existing tests |
| Playwright Chromium | All 4 existing tests passed. The administrator test now exercises operator enrollment, TOTP sign-in, recovery code display, reload and logout. |
| HTTP smoke checks | All 10 passed across the built API, Vite preview and Vite development server |
| Dependency audit | 0 advisories across 390 total and 280 production dependency records |

The additive `20261219000000_admin_mfa` migration applied to the existing PostgreSQL volume. Prisma reported no drift and a repeat deploy found no pending work. Previous checksums were unchanged. After verification the development database measured 9.41 MiB and held zero users, employees, sessions, or enrolled MFA accounts. No temporary test schemas or role fixtures remained.

Otplib 13.6.0 was the only new direct dependency. With 30 sequential Argon2id samples per operation, wrong-password verification measured 11.1 ms p50 and 13.5 ms p95. Unknown-account dummy verification measured 11.0 ms p50 and 12.8 ms p95. Those local KDF measurements exclude database, network, and queueing time.

| Drive | Free before implementation | Free after verification |
| --- | ---: | ---: |
| C: | 38.53 GiB | 38.18 GiB |
| D: | 132.04 GiB | 132.01 GiB |

The active pnpm store is `D:\.pnpm-store\v10` and the virtual store is under the workspace `node_modules\.pnpm`. Playwright reused the Chromium installation in `%LOCALAPPDATA%\ms-playwright`. Test output stays under the workspace on D:. There were no browser downloads, storage moves, cache removals, or host runtime upgrades. The earlier runtime rollback backups are retained.

**Phase 1.8 recommendation — GO for isolated local development using synthetic data after review.** Keep the loopback topology and existing container protections. Real credentials, employee data, and production deployment remain **NO-GO** pending ingress and least-privilege deployment verification, MFA key and recovery operations, container image scanning, and stakeholder approval of audit access and retention.
