# Phase 7E.1 — Functional acceptance

**Decision: GO for Phase 7E.2 installation and documentation using a fresh, isolated synthetic environment.** The existing Windows evidence store is blocked for in-place use with this baseline. Production, real credentials and real employee data remain **NO-GO**.

**Accepted baseline** `c4a21737f978f279299959072dbdea20721aaea1`. This review matched the required workflows to the tests and assertions in the exact-main CI run. Both jobs passed, including 98 PostgreSQL integration tests, 16 Chromium workflows, 10 HTTP smoke checks and coordinated recovery with verified cleanup. The historical Android results are supporting physical-device evidence. No full suite was rerun and no persistent service was started. [Exact-main CI](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/52244135544) · [Android closeout](phase-7c-verifikasi-perangkat.md)

| Workflow | Result | Evidence and scope |
|---|---|---|
| Authentication | PASS | Chromium exercised administrator MFA, login, reload and logout, employee role isolation and mobile redirect after session expiry. PostgreSQL tests exercised session and MFA failure paths. |
| Employee management | PASS | Administrator browser flow listed, searched, filtered, created, edited, provisioned and changed employment status. Integration tests covered activation, deactivation and concurrent lifecycle changes. |
| Attendance | PASS | Desktop administrator issued and revoked QR. Mobile Chromium scanned QR, captured and uploaded a synthetic selfie, checked in and out, opened authorized evidence and displayed history. Retrying after a lost response returned the original receipt. |
| Leave | PASS | Chromium covered submission, administrator approval, employee decision display and pending cancellation. PostgreSQL integration covered administrator rejection with a reason and private feedback. |
| Scheduling and status | PASS | PostgreSQL integration covered working hours, grace and shift-end boundaries, holiday configuration and exclusion, Jakarta dates, and status classification. |
| Reports | PASS | Browser exercised date validation, employee selection, daily detail and preview/download for daily, monthly and individual PDFs. PostgreSQL integration reconciled report classifications to fixture records, including uncertain history and leave. |
| Desktop and mobile UI | PASS | Chromium checked role-specific navigation and layout at the established widths, keyboard/dialog behavior, invalid report range, camera denial and the recoverable attendance network error. |
| Delayed loading across screens | NOT TESTED | The baseline has loading and busy states. The reviewed evidence did not deliberately delay each view or assert those states across workflows. |
| PWA | PASS | Exact-main Chromium verified installability, the standalone manifest, service-worker control, update waiting, public-only offline state and online return. Phase 7C separately recorded owner-confirmed physical Android installation and offline/reconnection on its earlier baseline. |
| Existing inherited-ACL Windows evidence root | FAIL | Read-only ACL metadata confirmed an unprotected DACL with 11 inherited entries. The exact baseline requires the protected private ACL. The R5 disposable Windows regression reproduced rejection before transition and successful service operations after a verified private copy. This is a blocker for reusing the existing root, not for a fresh installation. |

## Reproduce the installation blocker safely

1. On the D: checkout, build the exact baseline with the existing toolchain. Run `python -B scripts/recovery-pilot/test_evidence_namespace.py NamespaceTests.test_copy_transition_and_runtime` on Windows. The test creates and cleans up its own synthetic directory.
2. The test creates an inherited-ACL legacy leaf and asserts that R5 rejects it at evidence-root acquisition. It then copies the verified inventory to a new private sibling and exercises upload, publication, read and cleanup. The test passing confirms both the incompatible in-place path and the supported transition.
3. For Phase 7E.2, document fresh private-root setup as the default. Reuse of the existing Windows store requires separate approval for the [copy-only cutover](phase-7d-r5-security-remediation.md#operator-procedure-for-a-separately-approved-cutover). The actual legacy files and ACL were not changed, and migration eight was not applied to the persistent database.

## Remaining acceptance and backlog

- **Physical verification pending:** repeat install and standalone launch, camera permission and capture, and reconnection on the intended device set when approved. iOS, physical A4 print, screen readers and Android update behavior were not confirmed independently at this baseline. Use the existing [manual checklist](phase-7c-verifikasi-perangkat.md#matriks-uji-manual).
- **Operational verification pending:** document and rehearse a fresh isolated installation, including the private evidence root, restricted database credentials, administrator MFA enrollment and basic operator handoff. A live migration or evidence cutover is outside this decision.
- **Optional backlog:** add targeted browser checks for visible loading, double-submit prevention and recovery after a delayed response. No cosmetic defect was confirmed in the reviewed evidence.

All eight migration files retain baseline Git tree `ef9e43707b345844ac8d845865d6b95ffab566f0`. The 237 pre-existing untracked files and persistent resources were left in place. Issue #6 remains open. The PostgreSQL Alpine exception expires January 19, 2027 UTC, and Trixie remains rejected. [Issue #6](https://github.com/IsmaHaa12/presensi-desa-v2/issues/6)
