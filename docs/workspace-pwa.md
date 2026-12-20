# SIPDES V2 workspace and PWA

The workspace uses navy for the desktop navigation rail, neutral work surfaces and emerald for primary actions and confirmed states. A civic-building mark identifies SIPDES on sign-in and installed application icons. On smaller screens, a compact account header and role-aware bottom tabs sit outside the scrollable content area. The tab bar reserves space for the device safe area. A skip link moves keyboard focus to the content, and Escape closes the account disclosure and returns focus.

The employee dashboard reads today's record from the existing authorized attendance history endpoint. The daily summary pairs arrival and departure times under a navy greeting. A successful empty result displays that no times were recorded. A failed request displays a separate error state. The administrator dashboard pairs QR shortcuts with a list of up to three requests from the authorized pending-leave queue. Each QR shortcut preselects a type on the existing screen, where the operator must still press the create button. Administrator reporting is per employee. The supervisor dashboard explains the current access limits.

Authentication uses an accessible password reveal control, linked field guidance and a single six-digit numeric TOTP input with paste and one-time-code autofill support. Enrollment still uses manual key entry in the authenticator. The UI makes no external font, icon, or MFA enrollment QR requests.

## Install and offline behavior

Use the browser's install command when available. The production build registers a root-scoped worker only in a secure context, which includes the loopback preview used for synthetic verification. The manifest describes a standalone Indonesian workspace and supplies 192 px and 512 px PNG icons. A browser may present a different installation UI. [MDN installability guide](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)

Only these public files enter Cache Storage.

| File | Purpose |
| --- | --- |
| `/pwa/offline.html` | Standalone offline screen with a reconnect link |
| `/pwa/offline.css` | Offline screen styles |
| `/pwa/sipdes-192.png` | Public workspace icon |
| `/pwa/sipdes-512.png` | Public install icon, including maskable use |

The worker precaches exact URLs without credentials, disallows redirects and checks the expected MIME types and SHA-256 integrity values. The online app, its scripts, the manifest and all API traffic use the network. A failed navigation to an explicit workspace path, including `/dashboard/admin/akun`, falls back to the public offline screen when the worker and its public cache are ready. Requests with query strings cannot enter the static asset cache. The worker leaves API reads and writes, camera/evidence paths, QR data, authentication and recovery data outside its fetch handlers. The active client unmounts the workspace when the browser goes offline, releasing open camera sessions and discarding UI state. Reconnecting checks the server session again. Closing or losing connectivity does not perform a server logout. Offline submissions and background synchronization are disabled by design.

The production Content Security Policy allows only same-origin service workers and manifests. The preview marks browser documents and the worker script `no-store`; API `no-store` and camera, microphone and geolocation policies remain in place. A future HTTPS deployment must preserve these rules and serve the worker and the static assets on the same origin.

## Updates and verification

After editing any allowlisted asset, update its integrity value in the worker and increment the cache version. Deploy the worker and matching assets together. A new worker waits until all SIPDES tabs and installed windows close. The waiting notice asks users to save work before closing. Activation removes only older caches with the SIPDES public prefix. The worker does not force a refresh during an active form or attendance workflow. [MDN service-worker lifecycle](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)

Chromium tests check the manifest, browser installability, offline navigation, exact Cache Storage contents around authenticated requests and logout, and a waiting update. Synthetic screenshots show the desktop and mobile workspaces.

Manual verification remains open for the following workflows.

- Physical Android and iOS devices. Verify installation prompts, safe areas, offline and reconnect behavior, and front and rear camera consent, capture and release in both browser and installed modes.
- Assistive technology. Verify navigation, form labels and errors, status announcements, and dialog focus and return with VoiceOver, TalkBack and NVDA.

The reporting production gates remain open. [Issue #6](https://github.com/IsmaHaa12/presensi-desa-v2/issues/6)
