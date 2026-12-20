# Employee mobile redesign

Stage 1 uses the supplied internship report's printed pages 27–32 for wireframes and 33–45 for the implementation reference. Printed pages 27–29 establish the employee layout. Screenshots on pages 33, 34, 36, 39 and 40 show login, home, QR, selfie, leave and history. The administrator material informed scope only. The report and its photographs, names and technical instructions are excluded from the repository and synthetic fixtures.

The employee shell uses Beranda and Profil as its mobile tabs. The home grid provides direct routes to attendance, history, leave and profile. Work screens include a return action. Home and profile display the name and employee number returned by the existing authorized personal report, with the session username as a fallback. Home reads the latest recorded attendance from the existing history endpoint. The history screen uses an inclusive date range of up to 31 days and displays the API's classifications and check times, newest day first. The attendance screen retains the camera permission flow, manual QR entry, explicit selfie capture, separate submission and authenticated evidence access. Leave uses the existing categories and approval workflow.

## Differences from V1

| V1 concept | V2 Stage 1 behavior |
| --- | --- |
| Profile photo, job title, and lifetime attendance percentage | Current employee-authorized responses provide identity and bounded report totals. Missing fields and lifetime statistics are omitted. |
| QR imported from the photo gallery, or automatic selfie capture and submission | Camera scanning and manual QR entry remain available. The user explicitly opens the selfie camera, captures the image and submits it. |
| Daily QR, upload-directory photo links, and direct absence entry | V2 retains short expiry, purpose checks, replay protection, authorized evidence reads and leave approval. |
| Month-and-year history selector and combined leave categories | V2 uses bounded date ranges and the existing attendance and approved-leave statuses. It does not infer category-level totals from report data. |
| Administrator statistics, account settings and reports | Administrator redesign is outside Stage 1. |

The worker's four public cache entries are unchanged. The new profile route can use the existing public offline screen. No authenticated response, QR token, or evidence enters the offline cache. The original report is a visual reference and its hosting, credential and storage examples do not apply to this implementation.
