# Architecture decision record — proposed
Use a modular Laravel monolith with Vue, Inertia and Tailwind; MySQL or MariaDB with transactional InnoDB tables. Pin compatible supported versions after environment preflight. Prefer same-origin session authentication with CSRF protection; no separate API or microservices for initial scope.
Modules: Identity, Employees, Attendance, QR, Leave, Reporting, Settings, Audit.
Controllers validate and authorize; application services own transactions and business rules; database constraints enforce invariants. Store photos outside public web root; serve via authorized controller. No real employee data in fixtures.
## Logical schema (draft)
users: unique username, password hash, role, active flag.
employees: unique user reference, name, position, active flag.
attendance: employee FK, business date, check-in/out timestamps, status, policy snapshot; unique(employee_id,business_date).
attendance_evidence: attendance FK, event type, private object key, MIME, size; unique(attendance_id,event_type).
work_schedules, holidays, leave_requests, qr_challenges, audit_events, settings.
Use foreign keys, UTC timestamps, explicit business timezone, transactions and restrictive deletion. Finalize constraints after schedule/leave requirements are approved.
## Deployment
HTTPS, PHP runtime and database on modest hosting, private storage, scheduled backups and tested restore. PWA caches only public static assets; never authenticated responses or photos.
