# Employee management

This phase is for isolated loopback development with synthetic records and accounts. An MFA-verified administrator can open **Data pegawai** to search, filter and paginate the roster, view records, add or edit information, and confirm lifecycle changes. The employee record can be created independently of its login account.

## Account provisioning

Open an active employee's detail and select **Buat akun masuk**. Use a username beginning with `synthetic-` and a unique password of 16–128 characters generated with a password manager. The password goes through the existing bounded Argon2id worker pool. The API returns the employee record and its account-linked flag. The operator supplies the credential through an approved private channel for the synthetic test session. Production credential issuance, resets and handoff require a separate operational review.

Administrators provision employee accounts only. A username collision leaves the existing account intact. Requests require the record's current version, and each employee can be linked to one login. An inactive employee with a linked account cannot sign in. Reactivation allows new authentication and leaves previous sessions revoked.

## API

Every endpoint requires a valid MFA-verified administrator session. All responses use `Cache-Control: no-store`. Write requests use JSON and the existing same-origin CSRF proof obtained via `GET /api/auth/csrf`. Record IDs are positive bigint strings. Each response projects `id`, `employeeCode`, `name`, `position`, `status`, `version`, `accountProvisioned` and `updatedAt`.

| Method and path | Input | Successful response |
| --- | --- | --- |
| `GET /api/employees` | Optional `q`, `status` (`all`, `active`, `inactive`), `page` and `pageSize`. Defaults are an empty query, all statuses, page 1 and size 10. | 200 with `items`, `page`, `pageSize` and `total`, ordered by stable record ID |
| `GET /api/employees/{id}` | Path ID | 200 with employee detail |
| `POST /api/employees` | `employeeCode`, `name`, `position` | 201 with an active employee record |
| `PATCH /api/employees/{id}` | `version` and at least one of `employeeCode`, `name`, `position` | 200 with updated detail |
| `PATCH /api/employees/{id}/status` | `version`, `status` of `active` or `inactive` | 200 with updated status |
| `POST /api/employees/{id}/account` | `version`, synthetic `username`, operator-supplied `password` | 201 with account-linked employee detail |

Search uses a literal case-insensitive substring across the identifier, name and position. Query length is capped at 80 characters, page size at 50 and page number at 1000. The identifier accepts 3–40 uppercase letters, digits and hyphens after normalization. The first character must be a letter or digit. Names and positions are trimmed and must contain 1–120 characters.

Errors use the existing status and public message format. Validation failures return 400, invalid sessions 401, unauthorized roles or invalid CSRF 403, missing visible records 404, and stale versions, duplicates or disallowed state changes 409. A 409 requires reloading the employee before retrying a mutation. Repeating the current status is a conflict. Concurrent writes against one version can commit at most once.

## Authorization and database privileges

| Operation | MFA administrator | Supervisor or employee | PostgreSQL runtime login |
| --- | --- | --- | --- |
| List and view employee records | Entire single-village roster | Denied | Selected employee columns |
| Create and edit employee information | Allowed with validation and version checking | Denied | Explicit insert and update columns |
| Change employment status | Allowed with version check and confirmation | Denied | Status column update. The trigger can change only a linked employee account. |
| Provision an employee account | Allowed for active unlinked records | Denied | Execute the scoped function. Direct user inserts and direct link updates are denied. |
| Delete employee records, change roles or replace credentials | Denied | Denied | Denied |
| Append application audit events | Automatic in write transactions | Automatic for authorization denials | Insert and return event ID. Reads of event payloads and event mutation are denied. |

Apply the additive migration with the migration owner, then reapply the [runtime grant script](../apps/api/prisma/runtime-grants.sql) for a separately configured database login. The provisioning function has an explicit trusted schema search path and grants no public execution permission. The employee trigger constrains account updates to the employee role. Existing session-revocation triggers run in the same transaction. Employee audit events record the operator, action and internal target ID. Updates record affected field names. [PostgreSQL safe security-definer functions](https://www.postgresql.org/docs/17/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY)

## Stakeholder decisions

Confirm the source and correction policy for employee identifiers, job title conventions, deactivation and rehire rules, authorized operator assignment, secure credential delivery and reset, audit and inactive-record retention, and whether supervisors need explicitly scoped access. The current model uses an active/inactive lifecycle, one optional linked employee login, and administrator-only access. This phase stores an employee identifier, name, position and employment status.
