# Database engineering — Phase 1.4
The foundational schema and authentication migrations run on PostgreSQL 17. The checked-in migration SQL is authoritative for implemented constraints, including custom constraints and triggers. Business transaction rules and stakeholder decisions below remain proposals. [Migration verification and restore](ci.md)
## Scope and conventions
Single village, one work shift per business date initially. PostgreSQL timestamptz(6) for instants; DATE for business date derived server-side in configured timezone (default Asia/Jakarta). BIGINT generated identity primary keys; foreign keys restrict deletion of historical records. No production data in fixtures. All schema changes via Prisma migrations (custom SQL for constraints where needed) after scaffold.
## Tables
| Table | Key fields and constraints |
|---|---|
| users | id, username unique (normalized), password hash, role, active, timestamps |
| employees | id, unique employee_code, optional unique user_id FK, name, position, active, version, timestamps |
| work_schedules | id, weekday, start/end local time, grace minutes, effective_from, effective_to; validate non-overlapping effective periods |
| holidays | id, business_date unique, label |
| attendance | id, employee_id FK, business_date, check_in_at, check_out_at nullable, status, scheduled_start_at, scheduled_end_at, grace_minutes; unique(employee_id,business_date) |
| attendance_evidence | id, attendance_id FK, event_type, object_key unique, mime, byte_size, sha256, created_at; unique(attendance_id,event_type) |
| qr_challenges | id, token_digest unique, purpose, issued_at, expires_at, revoked_at nullable, issuer_user_id FK |
| attendance_qr_uses | challenge_id and employee_id restrictive FKs and composite primary key |
| leave_requests | id, employee_id FK, start_date, end_date, category, status, reason, decided_by nullable FK, decided_at nullable |
| leave_days | id, leave_request_id FK, employee_id FK, business_date; unique(employee_id,business_date); approved days only |
| audit_events | id, actor_user_id nullable FK, action, target_type, target_id, sanitized metadata JSONB, created_at |
| settings | key unique, validated JSONB value, updated_by FK, updated_at |
| idempotency_keys | id, user_id FK, operation, request_key, request_digest, result_reference, expires_at; unique(user_id,operation,request_key) |
## Invariants
Roles and statuses use application enums and database checks where supported. Check-out cannot precede check-in. Leave end >= start; challenge expiry > issue. Employee/user linkage must agree. No cascading deletion of attendance or audit. Deactivate accounts instead. Absence is derived from expected working days minus valid attendance/approved leave; do not silently mark future dates absent.

## Phase 2 employee lifecycle

Employee records are created active and may exist before an account is provisioned. The employee identifier is unique, normalized to uppercase, and separate from the internal bigint key. The existing attendance and leave foreign keys continue to reference that key. Existing rows receive an identifier derived from their bigint key. Their account links and historical references are preserved.

An administrator may deactivate an active record and reactivate an inactive record. A database trigger advances the version and timestamp on each update and synchronizes the linked employee account. Existing account triggers revoke sessions in that same transaction. Reactivation permits a fresh sign-in. Revoked sessions stay revoked. The lifecycle update rejects a legacy link to a supervisor or administrator so their account state is protected.

The API compares the submitted version to the current version and includes it in writes. The application locks and rechecks the administrator and their MFA-verified session before mutating a row and appending the audit event in one transaction. The provisioning function locks the target row and also checks its version, active status and absence of an account before inserting a fixed employee role and setting the link. The application hashes the supplied secret before opening the write transaction. [Employee API and database permissions](employees.md)
## Transactions
All attendance and leave approval operations acquire the employee row lock first, then read relevant day records. Recheck active status, business date, QR purpose/expiry/revocation, schedule and approved leave inside transaction. Check-in inserts attendance and evidence metadata atomically; unique constraint is final duplicate guard. Checkout updates existing record only if checkout is null. Same idempotency key and digest returns prior result; changed digest returns conflict. Retry deadlocks boundedly. Leave approval locks employee then checks attendance and overlapping approved days before inserting leave_days. Corrections use same locking order and audit reason.
Private image storage is not transactional: validate/re-encode and stage object before DB commit; on failure clean staged object, with periodic orphan reconciliation and grace period. Never expose object keys as public URLs.

## Phase 3 attendance implementation

Attendance reuses the work schedules, holidays, approved leave days, attendance, evidence, QR, and idempotency tables. The additive QR use table prevents a challenge from being reused by the same employee, including across a Jakarta date boundary. Different employees may share one valid challenge. The existing employee and date uniqueness constraint still controls check-in across different challenges.

The service locks the employee, their user and session, then the challenge. It reads the database clock and applies the Asia/Jakarta business date. The QR use, event, evidence metadata, retry key and audit event commit together. Work schedule times and the lateness margin are copied to attendance on check-in. Check-out uses the stored shift and the same business date. A future leave approval transaction must take the same employee lock before checking attendance and creating approved days.

Evidence is normalized and staged before the transaction. Publishing the completed file is the final operation before commit. Rollback releases staged bytes. An ambiguous commit can leave a private published file, so periodic cleanup waits one hour and checks the database before removing it. Successful retries reconstruct the original receipt from the stored event and evidence. [Attendance operations and evidence](attendance.md)
## Phase 4 leave management

The sixth migration extends the existing leave status enum with `cancelled`. A partial GiST exclusion constraint rejects overlapping inclusive approved intervals for an employee, including overlaps on holidays. Existing per-day uniqueness and approved-parent foreign keys remain in force. No new application table or extension is required.

The leave write routine locks the target employee, then the authenticated user and session, then the request. It rechecks the actor, MFA, current state, overlap and attendance. A single statement snapshots the scheduled non-holiday dates. The approval, active days and audit insert commit as one transaction. On revocation the routine transfers the former workday dates into `revoked_workdays`, sets `revoked_at`, and stores the correction reason in `decision_reason`. The original decision remains attributable. The audit row references the request without copying its private text. [Leave lifecycle and reporting inputs](leave.md)

The runtime role has column-level summary reads and execution rights on two schema-bound functions. It has no direct leave writes or direct reads of request and decision reasons. The detail function checks the session and ownership or administrator MFA. The NestJS service reads the authorized notes, summary and days in one repeatable-read snapshot. Other sessions see committed states only. [PostgreSQL row locks](https://www.postgresql.org/docs/17/explicit-locking.html)

## Phase 5 reporting

Daily reporting reads one consistent statement snapshot using existing runtime grants. It combines attendance with leave approval intervals, saved approval days and archived revoked days. Deriving the report does not mutate historical records or add migrations. [Classification rules](reporting.md)

## Indexes
attendance(business_date,status), attendance(employee_id,business_date) unique; leave_requests(employee_id,status,start_date,end_date); qr_challenges(expires_at); audit_events(target_type,target_id,created_at), audit_events(actor_user_id,created_at); idempotency_keys(expires_at). Verify plans with realistic synthetic data.
## Required integration tests
Concurrent check-ins; concurrent checkout; idempotency retry and mismatch; checkout before check-in; wrong/expired/revoked QR; approval vs check-in race; overlapping leave; holiday and timezone boundary; employee deactivation; unauthorized evidence read; failed storage and DB commit; audit rollback; report reconciliation; backup/restore.
Run against actual target database, not only SQLite. No claim of migration compatibility or performance until executed.
## Open decisions
Confirm actual schedules, overnight shifts, supervisor approval authority, photo retention, holiday sources, report formats and hosting. Leave categories for the isolated implementation are documented in the leave API.
