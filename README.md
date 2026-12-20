# presensi-desa-v2
Modern, secure, and mobile-first village attendance management system.

## Local development

Use Node.js 22.24.0 or a later security-patched 22.x release and the pinned pnpm 10.34.10. The commands below use `pnpm.cmd` on Windows PowerShell to work with script execution restrictions. On other platforms, use `pnpm`.

The [Phase 1.5.2 runtime remediation report](docs/runtime-remediation.md) records the current Windows and Docker security gate. The [Phase 1.5.1 runtime security report](docs/runtime-security-hardening.md) records the earlier host upgrades.

The [Phase 1.6 authentication guide](docs/authentication.md) explains the local HTTP opt-in, synthetic account bootstrap, and permission matrix. Authentication on a loopback HTTP origin requires the explicit opt-in in the API process.

The [Phase 1.7 security baseline](docs/security-baseline.md) covers administrator MFA activation, recovery, database roles, and verification.

The [foundation gate guide](docs/ci.md) describes automated verification, security evidence, and the disposable database restore test. The [Phase 1.8 verification report](docs/foundation-verification.md) records the results and review decision.

The [employee management guide](docs/employees.md) covers the administrator interface, account provisioning, and the API. Use synthetic records and accounts on loopback. The [Phase 2 verification report](docs/phase-2-verification.md) records the results, screenshots and open risks.

The [attendance guide](docs/attendance.md) covers work schedules, QR operation, employee self-service, private evidence storage, and the API. The [Phase 3 verification report](docs/phase-3-verification.md) records the merge review, CI evidence, screenshots and open risks.

1. Use the existing ignored root `.env` if the Compose database is already running. For a fresh local setup, run [Initialize-LocalEnv.ps1](scripts/Initialize-LocalEnv.ps1) to create a unique password, then run `pnpm.cmd db:up`.
2. Install, apply the checked-in migration, and build from the repository root.

   ```powershell
   pnpm.cmd install --frozen-lockfile --strict-peer-dependencies --engine-strict
   pnpm.cmd db:deploy
   pnpm.cmd db:migrate:status
   pnpm.cmd build
   ```

3. Start the apps in separate terminals.

   ```powershell
   $env:AUTH_ALLOW_INSECURE_LOCAL_HTTP = 'true'
   $env:AUTH_ORIGIN = 'http://127.0.0.1:5173'
   # Set AUTH_MFA_KEY in this terminal before using administrator MFA.
   pnpm.cmd --filter @sipdes/api dev
   ```

   ```powershell
   pnpm.cmd --filter @sipdes/web dev
   ```

The web app runs at `http://127.0.0.1:5173` and proxies `/api` to the backend on port 3000. `GET /api/health` checks API liveness. `GET /api/health/ready` queries PostgreSQL and returns HTTP 503 if the query fails. To smoke-test the built artifacts, run the API with `pnpm.cmd --filter @sipdes/api start` and the web preview with `pnpm.cmd --filter @sipdes/web preview` on port 4173.

Prisma and the API accept `DATABASE_URL`. In local development, they can derive it from the root `.env` used by Compose. For production, set `DATABASE_URL` in the process environment and serve the web build and API through an HTTPS reverse proxy on the same origin. The API binds to loopback in this scaffold. Browser code receives no database configuration.

The [reporting guide](docs/reporting.md) defines daily attendance totals, leave coverage after schedule edits, and report permissions.

The [workspace and PWA guide](docs/workspace-pwa.md) documents the interface, installability, offline asset allowlist, and worker updates.

## Verification

```powershell
pnpm.cmd typecheck
pnpm.cmd build
pnpm.cmd test:integration
# Install Chromium only if Playwright cannot find its existing browser.
pnpm.cmd --filter @sipdes/api exec playwright install chromium
pnpm.cmd test:browser
pnpm.cmd test:smoke
pnpm.cmd audit
pnpm.cmd audit --prod
```

The integration suite needs a development PostgreSQL database and permission to create a schema. It deploys the migrations into a uniquely named schema, writes synthetic fixtures through Prisma, runs HTTP tests against an ephemeral port, and drops the test schema at teardown. Run the smoke checks after building, with loopback ports 3000, 4173 and 5173 available.

The leave and attendance modules use Jakarta business dates, ISO weekdays, and the same employee lock. Approved leave days reference their request and employee through a composite foreign key. [Leave API, permissions and lifecycle](docs/leave.md)
