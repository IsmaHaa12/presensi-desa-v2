# Phase 1.6 authentication and authorization

SIPDES uses a NestJS authentication module in the existing modular monolith. PostgreSQL stores session and login-limit state. React and NestJS share Zod contracts. The browser calls the API on the same origin, through Vite's proxy during local development.

Administrator authentication now also requires the MFA flow described in the [Phase 1.7 security baseline](security-baseline.md). The verification results below record Phase 1.6.

## Local development

Use synthetic users and the loopback Compose database. After `pnpm.cmd db:deploy` and `pnpm.cmd build`, create accounts explicitly with the bootstrap command. Supply a unique synthetic password of 16–256 characters through its hidden terminal prompt.

```powershell
pnpm.cmd --filter @sipdes/api auth:bootstrap --confirm-local-synthetic admin synthetic-admin
pnpm.cmd --filter @sipdes/api auth:bootstrap --confirm-local-synthetic supervisor synthetic-supervisor
pnpm.cmd --filter @sipdes/api auth:bootstrap --confirm-local-synthetic employee synthetic-employee
```

Bootstrap checks the exact Compose database host, port, database and account. It accepts the public schema and generated integration-test schemas, requires the synthetic username prefix, and inserts only new users. Public registration is disabled by design. The accounts above do not require employee records. Each invocation uses the password supplied by the operator.

Set `AUTH_ALLOW_INSECURE_LOCAL_HTTP=true` in the API process and set `AUTH_ORIGIN` to `http://127.0.0.1:5173` for Vite dev or `http://127.0.0.1:4173` for the built preview. The API stays on `127.0.0.1:3000`. Local HTTP uses distinct cookie names and accepts only a canonical HTTP origin on `127.0.0.1`. Keep the loopback environment dedicated to trusted development tools because browser cookies are scoped by host across ports.

For a future deployment, run the API with `NODE_ENV=production`, set the exact HTTPS `AUTH_ORIGIN`, and inject a cryptographically random 32-byte base64url `AUTH_CSRF_SECRET` through the process environment. Use the same secret across API instances in a deployment. The reverse proxy serves the frontend and API on the same HTTPS origin and must supply appropriate security headers, including `frame-ancestors 'none'`. Local Compose settings are for synthetic fixtures.

## Authentication flow

1. The browser requests `GET /api/auth/csrf`. The server returns a signed ten-minute challenge to browser memory and sets the matching HttpOnly cookie. The signature binds the challenge to the session digest when a session cookie is present. Anonymous login uses an anonymous challenge.
2. The browser posts credentials to `POST /api/auth/login` with the challenge header. All state-changing API handlers must pass the exact Origin and signed challenge checks. Login limits run before password verification. Invalid passwords, unknown usernames, and disabled accounts receive the same 401 response.
3. Successful login issues a fresh 32-byte random opaque token in the session cookie and retires any existing session presented by that browser. Administrator password verification first issues a short-lived MFA challenge. It creates an authenticated session only after the additional factor succeeds. PostgreSQL stores the SHA-256 digest of each random token. The browser obtains a new CSRF proof after each cookie transition. [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
4. Protected calls validate the current account and session against PostgreSQL. Activity extends the idle deadline by up to 30 minutes, capped at eight hours after login. The session cookie is HttpOnly and SameSite Strict, with Secure and the `__Host-` prefix in production. `GET /api/auth/me` returns the session-derived user and expiration. React keeps this information in memory and revalidates when the page returns to the foreground.
5. `POST /api/auth/logout` revokes the authenticated session and clears both cookies. An account state change to its active flag, role, or password hash revokes its sessions in the same database transaction. React returns to the login page on expiration or an unauthorized session response. All API responses use `Cache-Control: no-store`, including errors.

Passwords use Argon2id v19 with 19,456 KiB memory, two passes, one lane, 16-byte random salts from the library, and a 32-byte hash. Unknown usernames and invalid stored encodings use a dummy verification at the same cost. Bootstrap requires longer synthetic passwords, and verification accepts the documented Argon2id profile. Retune the profile with a migration strategy when deployment hardware is selected. [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

## Permission matrix

| Permission | Administrator | Supervisor | Employee |
| --- | --- | --- | --- |
| Login and obtain an anonymous CSRF challenge | Yes | Yes | Yes |
| Read current user and revoke own session | Own | Own | Own |
| Read administrator placeholder | Yes | Denied | Denied |
| Read supervisor placeholder | Denied | Yes | Denied |
| Read employee placeholder | Denied | Denied | Yes |
| Revoke own MFA after password and fresh factor verification | Own | Denied | Denied |
| Change roles, manage other accounts, or access other users' records | Denied | Denied | Denied |

Global authentication and permission guards protect routes by default. A handler must explicitly declare a permission or bypass the full session guard for a narrow purpose. The MFA enrollment and verification handlers require a valid pending challenge and CSRF proof. Server-side roles and user IDs come from the validated session and current account. Login rejects extra credential fields. Current-user and logout operations derive their target from the session. Role-specific panels require permission on the corresponding API endpoint as well as the frontend. Supervisor approval authority still requires stakeholder confirmation before any business permissions are assigned. [NestJS guards](https://docs.nestjs.com/guards)

## Transactions and maintenance

- Login atomically consumes PostgreSQL fixed-window buckets with limits of five attempts per normalized username and 60 per socket peer per minute. Rate keys use domain-separated HMACs. The API ignores forwarded client IP headers, so a shared reverse proxy shares a peer bucket. Tune this budget against the deployed ingress before use beyond local development. A restart retains rate keys when the same production secret is supplied.
- Argon2 verification runs outside database transactions. Login locks the relevant account rows in ID order and rechecks the verified credential and active state before committing session rotation, issuance, and audit events. Concurrent successful credential logins may each issue a fresh token. No request can reactivate a predecessor token.
- Protected requests check active status and both deadlines and extend idle expiry in one database update. Logout and its audit event commit together. The database trigger revokes existing sessions when account security state changes, including deactivation followed by reactivation. Future business writes must enforce object ownership and any relevant account constraints at their transaction boundary.
- The API attempts bounded cleanup every ten minutes. It removes up to 500 session rows that have been idle-expired or revoked for seven days and up to 500 login-limit rows that expired over an hour ago. Cleanup skips locked rows. Audit events remain separate and are retained. The audit records successful and failed authentication, logout, session revocation, and authorization denial with internal identifiers and bounded metadata. Throttled requests do not add individual audit rows. Passwords, session tokens, CSRF tokens, and request bodies are excluded.

## Phase 1.6 verification

The additive `20261218220000_authentication` migration applied on PostgreSQL 17.12 with checksum `7de59302345ac4bc8ed7f6806046f20939e3e81eeebf4822c610d26bb79666ed`. The original migration retained checksum `7d2c2735e1cb56c3eb6c196ef749426198b2143400bcc8d61aca06b23c3604a9`. Prisma reported the database up to date, no drift, and no pending work on repeat deployment. The public schema has 15 tables and zero users, employees, sessions, or rate buckets. The empty session and login-limit tables and their indexes occupy 48 KiB and 24 KiB respectively. The measured database grew from 8.74 MiB before the migration to 8.97 MiB after verification. Integration and browser tests used short-lived isolated schemas. No test schemas remained after teardown.

Dependencies added were `@node-rs/argon2` 2.2.2, and the development-only `@types/express` 5.0.6 and `@playwright/test` 1.66.1. The full and production-only pnpm audits reported zero advisories across 381 and 271 dependencies respectively.

| Check | Result |
| --- | --- |
| Frozen lockfile install with strict peer and engine checks | Passed |
| Strict TypeScript checks and production builds | Passed for contracts, API, and web |
| PostgreSQL integration tests | 38 passed, including the 18 foundation tests |
| Playwright tests | 4 passed on headless Chromium 161.0.8219.4 |
| HTTP smoke checks | 10 passed across the built API, Vite preview, and Vite dev server |

The browser tests exercised login and logout, reload, role restrictions, expiration on a 375-pixel viewport, and login through a synthetic account created by the compiled bootstrap command. Production cookie attributes were checked at the API boundary. Public HTTPS termination and production ingress remain deployment verification tasks.

Run the KDF benchmark with `pnpm.cmd --filter @sipdes/api auth:benchmark` after building. On this Node 22.24.0 workstation, 30 sequential samples per operation measured 11.0 ms p50 and 13.7 ms p95 for hashing, and 11.0 ms p50 and 12.5 ms p95 for verification. These figures describe the local workload. The production web JavaScript bundle was 303.96 kB, with 92.63 kB gzip in the Vite build report. The installed Playwright Chromium and headless-shell directories occupy about 1,011 MiB together.

**Phase 1.7 recommendation — GO for isolated local development with synthetic data after architecture and security review.** Keep the loopback and container runtime mitigations. The Docker Desktop Go JOSE finding remains open with the reviewed CRI path disabled. Real credentials or employee data and production deployment remain gated on deployment validation, stronger administrator authentication such as MFA, and stakeholder decisions on permissions, privacy, and retention. [Phase 1.5.2 runtime findings](runtime-remediation.md)
