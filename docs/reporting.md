# Phase 5 attendance reporting

The report is read-only and covers one employee and up to 31 inclusive Asia/Jakarta dates. It uses a single PostgreSQL statement so daily rows and totals reflect the same committed state. It never changes attendance, leave or approval-day records.

| API | Permission |
| --- | --- |
| `GET /api/reports/attendance/mine?from=YYYY-MM-DD&to=YYYY-MM-DD` | Active employee with a linked account. Identity comes from the session. |
| `GET /api/reports/attendance/employee?from=YYYY-MM-DD&to=YYYY-MM-DD&employeeCode=...` | MFA-verified administrator. Looks up the exact employee code. |

Supervisors have no reporting permission. Responses contain the employee name and code, daily status, recorded check-in and check-out times, and counts. They exclude leave reasons, categories, photos, session details and other employees. Responses use the existing no-store policy. The module uses the existing column-level database grants. No migration, new database grant, dependency or export format is required.

## Calendar and leave rules

1. Recorded attendance takes precedence. Its stored status and times survive later changes to schedules, holidays or employment.
2. Approved leave covers the entire inclusive interval on workdays under the current calendar. An introduced workday inside that interval therefore counts as leave. The original approval-day snapshot also remains leave if a later change removes the workday or adds a holiday. A date inside the interval that was never a saved approval day and is still outside the work calendar remains off.
3. Revocation releases coverage beginning on the Jakarta date of revocation. Earlier dates still use the archived approval-day snapshot and the approved interval where the calendar shows a workday. The original approval, revocation reason and chronology remain in the leave record and audit trail. Withdrawn pending requests and rejected requests create no leave coverage. An approval can cover earlier dates in its requested range when a report is rerun.
4. For dates with no attendance or leave coverage, the effective schedule and holidays determine whether the date is off. Today and future scheduled dates remain pending. A completed scheduled date is absent only for an active employee and when it is later than the employee row's last Jakarta update date. The current schema has no employment interval history. Scheduled dates with uncertain employment are counted separately, including dates before or on a roster edit. This intentionally suppresses some absence classifications until employment history supports them.

The report is a live projection, so retroactive schedule or holiday edits can change unrecorded dates. Closed payroll periods, historical policy snapshots, statistical exports and approved real-data access require separate requirements. Reports do not use free text or claim legal attendance status. Development is limited to synthetic data.
