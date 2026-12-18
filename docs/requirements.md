# SIPDES V2 — Requirements (draft)
Status: proposed; validate with village stakeholders before deployment.
## Scope
Single-village deployment, Indonesian UI, mobile-first employee workflow, desktop-friendly administration. Preserve check-in/out, QR and selfie evidence, employee management, attendance history, leave and reports. GPS is optional and disabled by default.
## Roles
Admin manages employees, policies and reports; employee submits own attendance and leave. Supervisor approval role is proposed and must be confirmed. Deny access by default.
## Rules
Server time is authoritative; business date uses Asia/Jakarta by default. Configurable working schedules, holidays, lateness and checkout windows. One attendance record per employee/business date for initial single-shift scope. Checkout requires check-in. Repeated submissions must be idempotent. Leave requires approval; corrections require reason and audit trail. Historical records survive employee deactivation.
## Acceptance
Reject expired/wrong-purpose QR, unauthorized access, invalid images, duplicate check-ins and checkout without check-in. Test concurrent submissions, date boundaries, leave conflicts, report totals, private photo access, backup restoration and mobile camera permissions. No offline attendance submission in initial release.
## Open decisions
Actual village schedule, shift rules, approval authority, photo retention and lawful processing basis, hosting budget, reporting format, and whether GPS is required.
