# Phase 7A attendance PDF design

Phase 7B supersedes the Phase 7A absence and known-inactivity rules below. The PDF layouts and export security remain the same. [Current employment and reporting rules](phase-7b-historical-employment-design.md)

The owner approved the revised templates for isolated synthetic development. The implementation baseline is `87c470edcbe5e462543cc4b592286b78804a1f1a`.

## Existing reporting model

`ReportingController` exposes `mine` and `employee` JSON reports. `reports:own` scopes an active linked employee by session user ID. `reports:manage` belongs to administrators, and the existing session lookup requires an enrolled, MFA-verified administrator. The service uses one parameterized PostgreSQL statement for a consistent snapshot and computes counts for up to 31 inclusive days. The shared business day and check times use `Asia/Jakarta`. The current admin interface offers individual reporting. [Phase 5 reporting](reporting.md) · [Authorization](authentication.md)

Keep the JSON contracts and approved Phase 6 screens unchanged. Add the PDF feature to the existing NestJS reporting module. An export-specific projection should use the same attendance, leave, calendar and Jakarta rules without making one report query per employee. Use standing report permissions for initial delivery. All three PDF formats are administrator-only in this proposal. Employee access to the existing personal JSON report continues. Employee self-service PDF is an owner decision.

## Library recommendation

Recommend **`jspdf@4.2.1` for the bounded server-only prototype**, subject to a dependency review at implementation approval. It has bundled TypeScript declarations, a pure Node entry, and no browser binary requirement. Write pages directly with text, lines, and vector rectangles. The renderer owns row measurement, page breaks, repeated headings and page numbers, and uses the package only to emit PDF bytes. Test the published entry with Node 22.24.0 and the repository’s module settings. [Maintained upstream release](https://github.com/parallax/jsPDF/releases/tag/v4.2.1) · [Official npm metadata](https://registry.npmjs.org/jspdf/4.2.1)

| Candidate | Footprint and licensing | Decision |
| --- | --- | --- |
| jsPDF 4.2.1 | MIT. 30,192,058 bytes unpacked for the package, including alternate builds and maps. The default minified Node entry is 349,835 bytes. These figures exclude dependencies and describe different parts of the package. | Preferred. Three direct runtime dependencies and four browser-oriented optional packages are listed in npm. Evaluate the resolved footprint and omit unneeded optional packages only for this renderer if the isolated install supports it. Preserve existing platform optional dependencies. [npm metadata](https://registry.npmjs.org/jspdf/4.2.1) · [Distribution manifest](https://unpkg.com/jspdf@4.2.1/dist/?meta) |
| PDFKit 0.21.0 | MIT. 4,832,337 bytes unpacked before dependencies. Supports repeated headers. | Hold. The named release is affected by CVE-2026-151173 in embedded font handling, and its fontkit range permits releases affected by font-parsing advisories. Reassess only with a published PDFKit fix and a resolved patched fontkit. [PDFKit release](https://github.com/foliojs/pdfkit/releases/tag/v0.21.0) · [PDFKit CVE](https://nvd.nist.gov/vuln/detail/CVE-2026-151173) · [Fontkit CVE](https://www.cve.org/CVERecord?id=2026-151174) |
| pdfmake 0.3.16 | MIT. 12,112,898 bytes unpacked before dependencies. Declarative tables repeat headers. | Lower priority. It adds a resource-loading policy and brings the PDFKit dependency range above. [npm metadata](https://registry.npmjs.org/pdfmake/0.3.16) · [Upstream advisory history](https://github.com/advisories/GHSA-wp52-r2fp-4vmr) |

The recommended jsPDF release fixes the upstream HTML output and annotation issues. Perform a fresh advisory and license check on the exact resolved tree, including optional packages and lifecycle scripts, before accepting an install or lockfile. Keep jsPDF server-only. The renderer accepts normalized plain text, bounded numbers and fixed presentation settings. It emits PDF bytes without HTML, SVG, image or document imports, annotations, scripts, links, attachments, embedded files, or request-controlled paths, fonts and metadata. Use an allowlisted standard font initially and test that representative names round-trip. If names require unsupported glyphs, stop with a clear error and review a vetted licensed font before expanding coverage. [jsPDF release fixes](https://github.com/parallax/jsPDF/releases/tag/v4.2.1) · [Upstream security advisories](https://github.com/parallax/jsPDF/security/advisories)

## Endpoint contracts

Each route uses `@RequirePermission('reports:manage')`, the existing authentication, administrator MFA and session checks, and existing no-store security middleware. The initial UI can be a separate administrator reports view so the approved screens and employee flows remain intact.

| Endpoint | Contract |
| --- | --- |
| `POST /api/reports/attendance/pdf` | Same-origin JSON and existing `X-CSRF-Token`. Use a strict discriminated schema. `{"kind":"daily","date":"2026-12-18"}`, `{"kind":"monthly","month":"2026-11"}` or `{"kind":"individual","employeeCode":"SIM-01","from":"2026-10-01","to":"2026-10-31"}`. Validate actual calendar dates and enforce the 31-day inclusive range for individual reports. Allow dates through Jakarta today. A current-month report includes only dates elapsed through Jakarta today and prints the actual cutoff. |
| `201 Created` | Returns `reportId`, `expiresAt`, `generatedAt`, `empty`, and `simulation: true`. The server binds immutable PDF bytes to the requesting authenticated user and session. |
| `GET /api/reports/attendance/pdf/preview` | Same-origin request with `X-Sipdes-Report`. Rechecks role, MFA, session, ownership and expiry. Responds with `application/pdf` and an inline disposition. The UI opens the bytes as a Blob in a separate tab. |
| `GET /api/reports/attendance/pdf/download` | Uses the same header, authorization and bytes. Responds with attachment disposition and an ASCII filename built from the report type and normalized period. |

Security middleware sets `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. PDF responses also set `private` and omit cache validators. The export reference stays in component memory and travels in a header to keep it out of URLs. The UI disconnects the preview tab’s opener. Leaving the view or logging out closes the managed preview tab and revokes its Blob URL. Saved files remain under the operator’s control. Unknown, expired and cross-session references return `404`. The existing guard returns `401` or `403` for an unauthenticated or unauthorized request. Invalid input returns `400`, scope and output size errors return `422`, and throttling or saturation returns `429` or `503`.

The in-memory store indexes an export by its digest and binds it to the user ID and session ID. Entries expire after at most five minutes and are capped by the session expiry at generation. The store holds up to eight entries and 16 MiB of PDF bytes. Role, MFA and session checks reject reads after logout or revocation. The store sweeps expired entries every 30 seconds and a process restart clears all entries. The existing audit grant records generation and authorized delivery with bounded metadata. Export references, names and PDF bytes are excluded from audit events. Proxy and application logs must omit `X-Sipdes-Report`. The store requires review before horizontal scaling.

## Scope and historical interpretation

- **Daily and monthly** cover every entry in the administrator-visible employee roster at the snapshot, including inactive entries. Show roster scope and keep a stable sort by employee code and ID. Roster membership describes records available at the snapshot, separate from eligibility on individual dates. A missing historical roster entry cannot be reconstructed.
- **Individual** covers one exact employee code for up to 31 days, including inactive or unlinked employees when accessed by an authorized administrator. Missing codes use the existing not-found behavior. Empty village snapshots have an explicit empty page with zero totals.
- Preserve precedence for recorded attendance, approved or historically retained leave, off-calendar dates, then scheduled dates still pending. Retain earlier approval day snapshots after a schedule edit. Release coverage from the Asia/Jakarta date of a revocation. Display a dash for an unrecorded time. If check-in exists and check-out is missing, also display **Pulang belum tercatat** alongside the original **Tepat waktu** or **Terlambat** status. The monthly remark `PP` counts these days as a subset of **Hadir**, never as a second attendance day.
- **PDF-only conservative absence policy.** For past scheduled days with no recorded attendance or approved coverage, use **Belum pasti** unless a verified employment interval covers the day. The current `employees.active` and `updated_at` describe the current record and last edit. Even an active row is insufficient proof of historical employment. Keep this stricter PDF policy explicit, and document possible count differences from the existing JSON report. Retain a separate **Tidak hadir** bucket for later verified history support.
- Monthly totals count **hari-pegawai**, with exactly one primary classification per employee per reported day. **Hadir** combines recorded on-time and late arrivals. Preserve the actual report cutoff, distinct from the generation timestamp.
- Reports are snapshots of the data available when generated. A later schedule, holiday, approval or roster correction can change a regenerated report. Official close periods, immutable issued copies, verified historical identity and formal signature policy need separate decisions.

## Data and resource limits

Initial synthetic PDFs require no migration or expansion of runtime grants. Use explicit projections from the existing employee, attendance, work calendar and leave columns. Daily and monthly rows add the existing `employees.position` as a roster snapshot. The monthly projection may read the structured `leave_requests.category` for eligible leave days and pass only the resulting counts to the renderer. Keep private evidence, selfies, credentials, confidential leave reasons, and unrelated personnel fields outside the PDF projection. Reuse the approved append-only audit grant. Reject oversized rosters explicitly, without truncation or an N+1 query. Capture the roster bound, classification and database generation time in one statement snapshot, or in one short read-only repeatable-read transaction. Aggregate monthly counts in PostgreSQL. [Existing runtime grants](../apps/api/prisma/runtime-grants.sql)

The limits are 500 roster entries, 15,500 employee-days, 32 pages and 2 MiB per document. Each administrator can run one generation at a time, with up to four attempts per minute. There are two generation slots per process and up to 12 authorized deliveries per export. The query statement budget is 1.8 seconds. The renderer yields every 16 rows with a five-second budget and checks for disconnection. Capacity is reserved before querying. Authentication is checked again before publishing and delivering the bytes.

Before production, add reviewed effective-dated employment intervals such as `employee_id`, local `effective_from` inclusive, local `effective_to` exclusive, and audited provenance of validated changes. Prevent overlap, model hire, termination and reactivation explicitly, and preserve unknown gaps. Backfill only from verified records. Any migration, grant, historical reporting correction policy or retention scheme requires its own review. Historical employment intervals, deterministic Jakarta midnight revocation tests, and production-scale reporting benchmarks remain open. [Production readiness issue #6](https://github.com/IsmaHaa12/presensi-desa-v2/issues/6)

## Print layouts and letterhead

Use A4 portrait, solid rules, dark text, and neutral gray shading. Center the approved hierarchy above the separator on every page.

> PEMERINTAH KABUPATEN KEBUMEN\
> KECAMATAN AYAH\
> DESA PASIR

Reserve an empty slot for a future verified logo. The template repeats the period, **DOKUMEN SIMULASI**, column headings, and numbered footer. Keep rows intact and keep the final approval block together. The implementation may include a generation timestamp in WIB. The preview shows the report period.

| Layout | Table and totals |
| --- | --- |
| Laporan Presensi Harian | No. · Nama · Jabatan · Waktu Masuk · Tanda Tangan · Waktu Pulang · Tanda Tangan · Keterangan. Both employee signature cells stay blank. Keterangan retains the attendance classification and flags an unrecorded check-out separately. |
| Rekap Presensi Bulanan | No. · Nama · Jabatan · Hadir · Ijin · Sakit · Cuti · Dinas · TK · Ket. The last page totals the verified columns and explains the exception counts in Ket. |
| Laporan Presensi Perorangan | Keep the existing daily date, masuk, pulang and status layout. Retain its period totals and add **Pulang belum tercatat** to the existing status cell when it applies. |

The synthetic roster uses the literal **Jabatan simulasi** as a placeholder. A future report takes the job title from the authorized roster snapshot. Historical titles require historical source data. Render an unavailable title as an explicit placeholder and do not infer a post, civil-service grade or appointment. Use validated, server-controlled institutional text. The signature area stays blank under **Pejabat yang berwenang**. Official names, IDs, addresses, logos, stamps and signatures require verified configuration and separate production approval.

### Monthly administrative categories

| Register column or remark | Source and decision rule |
| --- | --- |
| **Hadir** | A recorded check-in with `present` or `late` counts once. The original punctuality classification remains available in the daily and individual views. **PP** is a subset of Hadir and calls out a missing check-out. |
| **Ijin**, **Sakit**, **Cuti**, **Dinas** | When the report classifier returns `leave`, map only a determinable structured category from eligible leave coverage. `izin` → Ijin, `sakit` → Sakit, `cuti` → Cuti, `dinas_luar` → Dinas. Apply the existing leave snapshots and Jakarta revocation boundaries before assigning the category. Attendance still takes precedence. |
| **IV** in Ket. | Unallocated leave days when the existing JSON response supplies only `leave`, or when structured category evidence is missing, unsupported, or conflicting across eligible records. Count the day once in IV. A structured category must be unambiguous after eligibility checks. Confidential reasons are never consulted. |
| **TK** and **BP** in Ket. | TK (Tanpa Keterangan) requires verified employment coverage for a completed scheduled day and a supported absence classification, without attendance or approved leave. Use **—** while that evidence is unavailable. Record `unknown` as **BP** (Belum pasti), never TK. |
| **LJ**, **BS** in Ket. | `off` → LJ (Di luar jadwal) and `pending` → BS (Belum selesai). Neither is eligible for TK. |

Use **—** when a category cannot be determined. A positive number with IV present represents only verified days in that category. A zero is valid only when the source breakdown is available and complete for the row or total. Reconcile the period as Hadir + supported leave buckets + IV + verified TK + BP + LJ + BS. PP is a check-out completeness count within Hadir and does not add to the denominator.

The revised local mockups in `.local/phase-7a/refinement` were printed with existing Chromium from synthetic rows. Each PDF has two A4 pages. The preview check verifies repeated table headers, simulation labels, reserved logo space, footer clearance, blank daily signature cells, neutral grayscale styling, and agreement between displayed values and source rows. The monthly source contains 1,020 employee-days. These remain visual references for later renderer verification.

## Dependency and verification evidence

The isolated lockfile resolved `jspdf@4.2.1`, `@babel/runtime@7.29.20`, `fast-png@6.4.0`, `fflate@0.8.4`, `iobuffer@5.4.0`, `pako@2.2.0` and `@types/pako@2.0.4`. Registry sizes sum to 33,289,771 bytes unpacked. The packages use MIT terms, with MIT and Zlib reported for pako. None has install lifecycle scripts. The pre-install lockfile audit reported zero advisories. The workspace lockfile resolved the same packages with jsPDF's four browser-only optional dependencies excluded. [npm package metadata](https://registry.npmjs.org/jspdf/4.2.1) · [Upstream security fixes](https://github.com/parallax/jsPDF/releases/tag/v4.2.1)

In the administrator reporting view, open **Dokumen PDF simulasi** and select **Laporan Harian**, **Rekap Bulanan**, or **Laporan Perorangan**. Choose a date or period and select **Siapkan PDF**. The authenticated preview opens in a new tab and the download uses the same immutable bytes.

The foundation workflow uploads three browser-generated synthetic PDFs and desktop and mobile screenshots as `synthetic-pdf-reports`. Renderer tests verify A4 media boxes, repeated headings, extracted labels and footer clearance. Use the generated files for print and assistive-technology review. The built-in Helvetica font supports a limited character set. The PDF is untagged. Historical employment intervals, production-scale benchmarks, official logo and signatory configuration, retention policy and production approval remain open. [Production readiness issue #6](https://github.com/IsmaHaa12/presensi-desa-v2/issues/6)
