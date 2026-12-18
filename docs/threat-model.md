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
