# Phase 7D-R2 database privilege hardening

Synthetic implementation against application baseline `a664a150c6a59268f2594163525a0b87d9d8faec`. The seven historical migrations remain byte-identical. The eighth migration, `20261226120000_provisioning_authorization`, locks the target employee first and revalidates the administrator, session, factor enrollment and both expirations after the session lock. It validates version, employee activity and account absence, creates only an employee account and commits its link and audit event together. It revokes the legacy routine's direct grants and leaves its body incapable of provisioning even if invoked by an owner. Apply the checked-in deployment grants after migration and before the new API receives traffic.

## Privilege inventory

| Responsibility | Before | Synthetic target |
| --- | --- | --- |
| Runtime | Dedicated login in CI smoke, with validated grants. Local launch could use its configured synthetic database. | Explicit staging/production DSN and startup preflight for role identity, elevated attributes, memberships, schema/database creation and ownership. Reconciled schema, routine, sequence, table and column ACLs and future defaults give only the enumerated grants. |
| Owner and deploy | CI bootstrap operator ran deploy as a superuser. Migration configuration could fall back to the runtime URL. | Non-login owner. The deployment login has no inherited ownership and can explicitly assume it. Migration execution requires its own URL. Definer owners and trusted search paths are checked before runtime grants are assigned. |
| Backup and restore | The bootstrap operator backed up and restored to the same cluster. | A read-only login is granted the required schema/data and sequence reads. A separate restore login assumes ownership into an independent, network-isolated cluster with fresh role provisioning. |
| Operator | The CI bootstrap role performed setup and synthetic fixture administration. | The bootstrap role still performs privileged fixture/setup actions. Neither the application nor backup or migration activity relies on that credential. Production operator access and custody remain for a later approval. |

`deployment-grants.sql` is for a dedicated database with the application owner already set. It refuses unsafe runtime memberships and unexpected definer ownership or search paths. It removes stale direct and public ACLs in the target schema, then applies the reviewed runtime grant list. Reconcile role membership and ownership explicitly before running it. No global roles are created by the Prisma migration. The CI role provisioning and restoration are disposable examples for review.

## Verification and operational boundaries

Local strict API TypeScript checks and 14 focused PostgreSQL tests passed on an independent loopback cluster using the approved cached Linux amd64 image. Fresh and repeated deployment under the dedicated migration identity and ACL application passed. The persistent development database was outside verification. The draft PR records exact-head CI verification and clean-cluster restoration evidence.

The first CI run exposed fixture logins relying on `PUBLIC CONNECT`. The fixture harness now gives each generated login explicit CONNECT and revokes it at cleanup. The full and production audits also flagged Prisma's transitive `mysql2` 3.24.4. The scoped override pins the patched 3.25.0 release. SIPDES uses PostgreSQL, and the advisory is in Prisma's MySQL dependency. The audit gate remains unchanged. [Advisory GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)

Final review reproduced a startup failure on the original head with a malformed synthetic DSN. Nest logged the URL parser's input before the generic startup message. PostgreSQL URLs are now validated before Nest and at the adapter and migration entry points. Startup reports fixed messages for invalid settings, failed database checks and rejected privileged logins without including the original exceptions. CI runs process-level regressions with synthetic markers and uses its restricted-runtime smoke test to verify successful startup. The persistent database is outside these tests.

The review traced employment and leave mutations to their existing transactional, session-checked routines. Attendance mutations continue to revalidate authorization and write audit records transactionally. Some direct profile, attendance policy and authentication writes remain granted to the shared runtime identity. PostgreSQL session lookup adds a consistency check, while the runtime can still access cross-employee data and write authentication session rows. It does not independently authenticate a person against a compromised runtime connection. Independent audit custody, retention policy, production transport and credential lifecycle, coordinated evidence/key recovery, physical verification and institutional approvals remain open. The Alpine exception expires January 19, 2027 UTC. Trixie remains rejected.

### HTTP smoke diagnostic follow-up

The smoke command validates loopback, both database logins and the matching host, port and pathname before starting services. Cookie checks inspect individual attributes. Username, session-role, header, response-body and HTML checks use boolean results with fixed messages. Smoke-managed API and Vite processes have private output. Unrecognized errors from HTTP, JSON parsing, schema validation, Prisma and cleanup produce a fixed failure and a nonzero exit. Request headers, cookie values, tokens, parser inputs and exception causes are outside the smoke report.

The focused suite passed all 11 local subprocess tests. It captures both streams in memory, checks for a synthetic marker and verifies the exit status and diagnostic without publishing captured text. CI also exercises successful HTTP and restricted-login workflows against a disposable database. The draft PR verification record identifies the corrected commit and its CI run. These checks cover the smoke harness; operator-enabled process tracing and external log collectors require separate review.

## Cutover and recovery

Before any separately approved persistent deployment, verify a compatible isolated restore of the pre-change archive and preserve the existing volume and backups. Record exact app and migration hashes, drain application writers, apply the forward migration as the deployment principal, reconcile runtime ACLs and verify deployment against the restricted login. Smoke provisioning and confirm only one durable audit event per successful operation. If deployment fails after the migration, keep writes stopped and correct grants or deploy a reviewed forward fix. The earlier application expects the retired function and cannot safely be restored on the upgraded schema. For an approved pre-change restore, use a distinct target, confirm migration, role, audit and data parity, and account for intervening writes before reopening service. No such deployment or restore is authorized by this draft.

Production, real credentials and real employee data remain **NO-GO**. [Issue #6](https://github.com/IsmaHaa12/presensi-desa-v2/issues/6)
