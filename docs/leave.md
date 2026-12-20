# Leave management

Employees open **Pengajuan izin** to submit or review a request. An MFA-verified administrator opens the same navigation item to search the queue, inspect details and decide. Supervisors have no leave permission. Use synthetic accounts and brief synthetic reasons.

## API and permissions

All paths below start with `/api/leave`. The server derives the employee and operator from the authenticated session. Mutations require the existing same-origin CSRF proof and JSON input. Authenticated responses use `Cache-Control: no-store`.

| Method and path | Caller | Request and result |
| --- | --- | --- |
| POST `/requests` | Active linked employee | Supply `category`, `startDate`, `endDate`, `reason`. Returns 201 with the new string ID. |
| GET `/requests` | Employee | Own history. Optional positive `page` starting at 1. |
| GET `/requests/{id}` | Employee | Own request with reasons, decision times and approved or revoked workdays. An inaccessible ID returns 404. |
| POST `/requests/{id}/cancel` | Employee owner | Empty object. Cancels a pending request. Returns 200 with its ID. |
| GET `/admin` | MFA administrator | Optional `page`, `q` (employee name or code), `category` and `status`. |
| GET `/admin/{id}` | MFA administrator | Request detail, including the private notes needed for review. |
| POST `/admin/{id}/decision` | MFA administrator | Supply `action` of `approve`, `reject` or `revoke`. Rejection and revocation require `reason`. Returns 200 with the ID. |

Lists return up to ten items in descending ID order and a `hasNext` flag. List responses omit free text. New submissions accept `izin`, `sakit`, `cuti`, and `dinas_luar`. Input contracts reject unknown fields, invalid dates, reversed ranges, blank reasons, control characters and reasons longer than 500 characters. The form asks users to omit diagnoses. There is no upload field.

## Lifecycle and dates

| From | To | Actor and effect |
| --- | --- | --- |
| New | Pending | Employee files a single-day or multi-day request. Overlapping pending proposals may coexist. |
| Pending | Cancelled | Owner withdraws. |
| Pending | Rejected | MFA administrator records feedback for the owner. |
| Pending | Approved | MFA administrator confirms the period and materializes the applicable workdays. |
| Approved | Cancelled | MFA administrator revokes with a reason. The original approver and decision time survive. The correction audit event identifies the correcting administrator, and the request retains its former workdays. |

Rejected and cancelled records are terminal. An employee can submit a replacement for a corrected period. An administrator cannot decide their own request. An inactive employee's request can be rejected or its approval revoked. Approval requires active employment.

Start and end are inclusive Jakarta calendar dates in `YYYY-MM-DD` form. A 366-calendar-day limit bounds work in one transaction. Approval snapshots the established weekday schedule and holiday calendar. A range without a scheduled, non-holiday date stays pending and returns 409. Existing attendance on any date in the range or an overlapping approved period also returns 409. Pending, rejected and cancelled requests contribute zero active leave days. To classify a working day covered by an approval, the report follows the saved approval days and effective approval interval. [Calendar and revocation rules](reporting.md) The approved interval also blocks new attendance if a later schedule edit introduces a workday within it.

Validation returns 400. Missing authentication returns 401. Unauthorized roles and self-decisions return 403. A missing or other employee's request returns 404 on the employee detail and cancellation routes. Decisions against stale state return 409. After an uncertain network response, refresh history before resubmitting. Creation is a new proposal on each successful POST.

## Decisions requiring stakeholder review

Confirm supervisor authority, submission and correction windows, whether overlapping proposals should be accepted, and how historical schedule changes should affect reporting. Quotas, statutory entitlements, retention, real-data access, medical documentation and notification channels require separate decisions. This phase provides decision feedback in the application.
