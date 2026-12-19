# Phase 3 attendance engine

This phase runs on loopback with synthetic accounts and images. An MFA-verified administrator can open **QR presensi**. An active employee with a linked account can open **Presensi** to scan a QR or enter its alternate code, take a swafoto, submit attendance and view their history. Camera access requires a user action and applies on the same-origin web page. The API and web permissions continue to disable microphone and geolocation access. [Browser camera policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/camera)

## Work policy

Configure an effective schedule for each working weekday using the administrator API. Monday is 1 and Sunday is 7. Each schedule uses inclusive effective dates and local Jakarta wall times. Close an open schedule before creating a successor for the same weekday. PostgreSQL rejects overlapping periods. This example sets Monday hours using synthetic data.

```json
{
  "weekday": 1,
  "start": "08:00",
  "end": "16:00",
  "graceMinutes": 5,
  "effectiveFrom": "2026-12-21",
  "effectiveTo": null
}
```

The server uses PostgreSQL time and derives the business date in Asia/Jakarta. Check-in requires an effective schedule, a workday without a configured holiday or approved leave, and a time before shift end. The exact end of the grace period still counts as on time. For isolated development, check-in may occur earlier on the same business date. Check-out can occur after check-in on that date, including after scheduled shift end. The attendance row holds its check-in schedule snapshot.

## API

All requests use the existing authenticated cookie. Write requests also require the same-origin CSRF proof. Administrator operations require a current MFA-verified session. Employee operations use the employee linked to the authenticated account.

| Method and path | Input and response |
| --- | --- |
| `POST /api/attendance/challenges` | Administrator JSON `purpose` of `check_in` or `check_out`. Returns 201 with purpose, ID, expiry and the QR token. |
| `PATCH /api/attendance/challenges/{id}/revoke` | Administrator revokes the QR. Returns 204. |
| `GET /api/attendance/policy` | Administrator reads up to 100 schedule and 100 holiday entries. |
| `POST /api/attendance/schedules` | Administrator creates an effective schedule. Returns 201 with its ID. |
| `PATCH /api/attendance/schedules/{id}/end` | Administrator supplies `effectiveTo` to shorten an effective period. Returns 204. |
| `POST /api/attendance/holidays` | Administrator creates or updates `date` and `label`. Returns 204. |
| `POST /api/attendance/events/{event}` | Employee sends binary `image/jpeg`, QR in `X-Sipdes-QR`, and a UUID v4 in `Idempotency-Key`. Returns 200 with the stored receipt. |
| `GET /api/attendance/history?page=1` | Employee reads 20 personal records per page, most recent first. |
| `GET /api/attendance/evidence/{id}` | Employee reads their own JPEG with no-store headers. Unavailable and other employees' evidence return the same 404. |

The QR contains 32 secure random bytes and expires after 90 seconds. Its stored digest can be used once per employee. A successful request can be retried for 48 hours with the same event, key, QR and original JPEG bytes. It returns the original receipt even after the QR expires, subject to the current account and session. A changed request under the same key returns 409. The application records attendance, evidence metadata, a retry record and the audit event in one transaction. Audit records contain internal IDs and actions.

## Evidence storage

Uploads accept JPEG up to 1,500,000 bytes. Images must have a shorter side of at least 120 pixels, a longer side no greater than 1920 pixels, and at most 2,764,800 pixels. Sharp decodes with the warning threshold, applies orientation, and re-encodes at up to 1280 × 960 without source image metadata. Four concurrent uploads are admitted per process. The application neither requests geolocation nor performs facial analysis. [Sharp input options](https://sharp.pixelplumbing.com/api-constructor/)

The default folder is `.local/attendance-evidence` under the project. The optional `ATTENDANCE_EVIDENCE_DIR` environment variable selects another direct child of the private `.local` directory. The directory is excluded from Git and Vite's file serving. Filenames use random keys and responses omit them. MIME, length and SHA-256 are checked against stored evidence metadata before serving.

A file is staged with exclusive creation and synchronized before database work. The transaction publishes the completed file as its last action. Cleanup removes staging files and periodically reconciles old published files against committed evidence references. A one-hour grace period protects in-flight work. Local backup and restore planning must cover the files and database together. Existing CI logical database backups verify schema and relational data. [CI guide](ci.md)

## Stakeholder decisions

Confirm the actual schedules, early arrival and checkout windows, holiday sources and correction procedures, whether any other roles can review evidence, lawful basis and retention for photos, how to handle loss of camera access, and acceptable QR relay risk. Overnight shifts and GPS use require separate review. Use synthetic fixtures until privacy and deployment reviews approve a wider scope.
