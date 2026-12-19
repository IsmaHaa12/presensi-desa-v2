# Threat model — initial
Assets: identity, attendance integrity, QR signing material, photos, reports, backups.
Trust boundaries: untrusted browser, authenticated application, database, private storage, admin operations.
| Threat | Required mitigation |
|---|---|
| Credential theft | Argon2id where supported, rate limits, session rotation, secure cookies, admin MFA evaluated |
| QR replay/sharing | Short-lived server-issued purpose-bound challenge; per-user event uniqueness; acknowledge live sharing remains possible |
| Unauthorized record/photo access | Policies on every request, private storage, negative authorization tests |
| Upload abuse | Size and pixel limits, strict decode, image re-encode, random storage names, reject malformed files |
| CSRF/XSS/SQL injection | Framework CSRF, escaped rendering, parameter binding, validation, CSP |
| Concurrent submissions | Unique constraints, transactions, idempotency and concurrency tests |
| Insider alteration | Restricted correction workflow, reason, append-only application audit events |
| Data leakage | No production data in Git, logs or fixtures; retention policy and encrypted backups |
| GPS spoofing | Optional signal only; never claim proof of physical presence |
Release gate: no unresolved critical/high findings; test restore, permissions, camera workflow and stakeholder acceptance. Legacy exposed secrets must not be reused. Confirm privacy and retention requirements with village before collection.

## Phase 1.7 authentication boundary

The current review covers the isolated synthetic-data topology. Its additional assets are TOTP enrollment grants and seeds, one-time recovery codes, pending challenges, opaque sessions, the MFA encryption key, and authentication audit records. The browser, HTTPS edge, NestJS process, database runtime role, migration owner, and deployment secret provider have distinct trust responsibilities. [Security baseline and verification](security-baseline.md)

| Threat | Current control | Residual risk or deployment review |
| --- | --- | --- |
| Stolen administrator password or attempted MFA bypass | Pending challenge is separate from a session. Enrollment also requires an operator-provisioned grant. Administration requires an MFA-verified session. | TOTP and recovery codes can be phished. Establish the production recovery and operator identity workflow. |
| TOTP or recovery replay, including parallel requests | Account locking, a monotonically advancing TOTP step, and transactional single-use recovery codes and challenges. | A stolen unused recovery code still has value with a valid password. Store codes securely and review custody. |
| Account discovery and password verification saturation | Shared errors, same-cost dummy verification, HMAC-keyed buckets, bounded JSON bodies and at most eight admitted password checks per process. | Database lookup paths and scheduling differ. A peer budget shared by a proxy can affect availability. Validate the real ingress and capacity. |
| Session theft, fixation, or forged state change | Digest-only opaque sessions, rotation, idle and absolute timeouts, account-change revocation, HttpOnly Strict cookies, and Origin- and cookie-bound signed CSRF proof. | Treat co-resident loopback tools as trusted. Confirm HTTPS termination, cookie flags through the real proxy, and safe secret delivery before deployment. |
| Script injection, clickjacking, cached identity data, and disclosure through errors | Restrictive built-page CSP, frame denial, no-store API responses, production HSTS on the API, and bounded error messages. | Complete the edge header review and content validation for each future data-bearing feature. |
| Audit alteration or abuse of database privileges | The separate runtime grant set appends audit rows and denies audit alteration, credential writes, and DDL. Audit entries use controlled actions and internal identifiers. | Owners and infrastructure operators remain privileged. Decide immutable export, access review, retention, and deletion with stakeholders. |
| Backup or key compromise and container supply-chain problems | TOTP seeds are encrypted with AES-256-GCM and recovery values are stored as digests. Existing rollback backups and CRI mitigations remain in place. | Protect database backups and the MFA key in separate controls. Establish rotation, restore, release scanning, and remediation processes. |

## Phase 1.8 CI boundary

Treat pull request code as untrusted. GitHub-hosted jobs use a read-only repository token with checkout credential persistence disabled. Test PostgreSQL credentials are generated for each runner and grant access only to its disposable database. Public job artifacts contain inventories and redacted verification evidence. The database archive is private to the verification step. Review workflow changes and make both checks required before relying on CI to enforce a merge policy. [Foundation gate guide](ci.md)

The CI image starts as the PostgreSQL user, which skips the image's privilege-switch helper. No test calls BusyBox's FTP client. The raw image scan still includes the bundled helper and affected BusyBox packages. The scoped CI review expires and applies only to the pinned digest and recorded advisories. Review the deployed image and startup path separately before admitting real data. [Synthetic CI image review](../.github/postgres-ci-image-review.json)

## Phase 2 employee management boundary

| Threat | Current control | Residual risk or deployment review |
| --- | --- | --- |
| Guessing another employee ID or forging operator privileges | Global guards require an MFA-verified administrator session for every employee endpoint. Guards run before a record lookup. Employee and supervisor roles have no roster or detail permission. | Revisit object-level authorization if stakeholder approval extends access to supervisors or another village. |
| Mass assignment or administrator privilege changes | Strict request contracts and explicit projections limit accepted and returned fields. The database provisioning function creates a fixed employee role and never updates a conflicting username. The runtime cannot set links directly or modify the users role or active columns. | Operators with migration ownership can change the database independently of application authorization. |
| Lost updates, duplicate accounts, or account use after deactivation | Unique indexes, version-checked writes, constrained provisioning with a row lock, and transactional session revocation. Mutation transactions recheck and lock the administrator and session. | A read already authorized before revocation can finish. Deployment must keep a trusted time source and verify proxy behavior. |
| Credential or roster disclosure | Same-origin CSRF protections, no-store responses, Argon2id, and bounded provisioning work. Provisioning excludes passwords, hash and username from the employee projection and audit metadata. | Approve secure credential handoff, resets and retention before operating with real accounts. |
| Missing, forged or sensitive audit records | The authenticated operator and internal employee ID are recorded in the transaction. Updates record field names. Runtime grants deny audit reads, edits and deletion. | A compromised runtime login can attempt its permitted SQL directly. Preserve off-system audit integrity and establish a stakeholder-approved retention policy. |

## Phase 3 attendance and evidence boundary

| Threat | Current control | Residual risk or deployment review |
| --- | --- | --- |
| QR theft, sharing or replay | Random 256-bit challenges expire after 90 seconds and are purpose-bound and revocable. PostgreSQL stores a digest and one use per employee and challenge. | A live QR can be relayed to another active employee. A QR or photo alone provides limited evidence of physical presence. |
| Cross-account attendance or evidence access | Employee identity comes from the authenticated session. Writes revalidate the employee, user and session under locks. History and images are scoped to the owner and use no-store responses. | New roles and access to other employees' records require a separate authorization review. |
| Duplicate or late submissions | The employee lock serializes check-in and check-out. A database uniqueness constraint and 48-hour retry receipt scope handle concurrent submissions. PostgreSQL supplies time and Jakarta supplies the business date. | Ingress latency can affect when a request reaches the transaction. Confirm shift and check-out windows with stakeholders. |
| Malformed image inputs or exposure | Same-origin camera permission, authenticated bounded JPEG upload, strict decode and re-encode without metadata, private staged storage, and authenticated integrity-checked serving. Vite's filesystem allowlist excludes private data. | Native codecs require ongoing advisory review. Confirm deployment isolation, retention, encrypted backup and recovery of photos and database together. |
| Files left by application or database failure | Rollback discards staging references. A bounded sweep only removes aged managed files after checking for committed evidence references. | An abrupt host failure can still require coordinated restore and integrity checks. The current stage uses one trusted local host. |

## Phase 4 leave boundary

| Threat | Enforcement | Remaining exposure |
| --- | --- | --- |
| Another employee's reasons or medical details become visible | Strict owner scope, MFA checks for administrators, summaries without free text, private detail retrieval, and no-store responses. The runtime role cannot directly select either reason column. | Administrators can read reasons for review. Free text can contain information a person enters despite the form guidance. Define retention and access review before handling real data. |
| Forged or repeated decision | The request accepts a bounded action and reason. The database rechecks employee status, actor role, session expiry, revocation, administrator MFA and self-decision under locks. A stale decision receives 409. | Trusted database owners and a compromised shared application credential exceed the HTTP threat boundary. Production requires separate credentials, monitoring and operator controls. |
| Approval conflicts with check-in or another approval | Both take the employee row lock before checking dates. Inclusive approved intervals have a database exclusion constraint. The approved days and audit entry commit together. Revocation keeps the former days and original decision. | Subsequent schedule changes need a stakeholder-approved historical correction policy. |
| Notes leak through observability or audit | Parameterized operations, sanitized HTTP errors and bounded audit rows containing actor, action and request ID. The private correction reason stays linked to its audit event through that request. Definer functions pin the trusted search path and revoke public execution in the migration transaction. | Confirm database statement logging, tracing, backup encryption and restricted restore access in the eventual deployment. [PostgreSQL function security](https://www.postgresql.org/docs/17/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY) |
