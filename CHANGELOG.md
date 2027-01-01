# Changelog

Notable updates to Vik’s Store Report.

## [4.16.2-beta] - 2027-01-01

### Fixed

- Completed Google Drive sign-in through a same-origin navigation bridge so iPhone Safari/PWA stores the app-origin session cookie before returning to the login screen, instead of relying on a JavaScript fetch to set it during the OAuth redirect.

## [4.16.1-beta] - 2027-01-01

### Fixed

- Fixed Google Drive sign-in on browsers that did not keep the cross-origin session cookie after the Google redirect, including iPhone Safari/PWA, by setting the host-only session cookie on the app’s own origin through a short-lived single-use handoff code.
- Existing Google Drive sessions are migrated to the app-origin cookie automatically when the browser still has the previous sign-in cookie.

## [4.16.0-beta] - 2027-01-01

### Changed

- Hardened Google Drive sign-in so durable session tokens are no longer placed in URLs or browser storage. Production uses a secure host-only cookie, while local development uses short-lived, single-use, origin-bound exchange codes.
- Upgraded backups to an authenticated AES-256-GCM format with PBKDF2-HMAC-SHA256 (600,000 iterations); older backups remain readable.
- Raised the minimum encryption password to 12 characters and rejected only-number, repeated and common passwords for new backups and PDFs.
- Added browser security headers and tighter backup import size limits.

### Security

- Restricted Google Drive sign-in requests to approved origins and disabled local-development origins in production by default.
- Removed inline scripts from the Google Drive sign-in callback page.

## [4.15.1-beta] - 2027-01-01

### Fixed

- Removed duplicate text drawing in the report’s daily performance table so Takings values render cleanly without ghosting.

## [4.15.0-beta] - 2027-01-01

### Changed

- Redesigned the weekly PDF report to match the app’s modern neutral look: light cover with the app icon, Instrument Sans typography, white bordered cards, charcoal featured total, light table headers, sentence-case labels and refined spacing/palette.

## [4.14.4-beta] - 2027-01-01

### Changed

- Unified the app icon across the login, boot/update, About, browser/PWA and in-app header surfaces around the top-bar design.

## [4.14.3-beta] - 2027-01-01

### Fixed

- Kept the login title centered by positioning the **beta** badge outside the title’s layout width.

## [4.14.2-beta] - 2027-01-01

### Added

- Added the **beta** label beside the login screen title, matching the in-app header.

## [4.14.1-beta] - 2027-01-01

### Fixed

- Report generation now finishes any pending Google Drive backup and uploads the PDF to Drive before showing the report download dialog, under a single **Generating report** progress panel.

## [4.14.0-beta] - 2027-01-01

### Changed

- Redesigned the login screen with a white canvas, glass card, Instrument Sans typography, and a still app logo; the pulse now appears only on the update screen.
- Modernised the app with a neutral light/dark glass theme, restrained surfaces and radii, orange accents, and sentence-case labels.
- Kept the About, boot, and update screens light in both light and dark themes.
- Replaced native browser confirm prompts and legacy progress widgets with shared glass dialogs and overlays.
- Consolidated the theme styles into the main stylesheet and removed unused legacy CSS.

### Fixed

- Fixed the onboarding backup-import success overlay so it appears above the setup wizard and clears cleanly.

## [4.13.37-beta] - 2027-01-01

### Fixed

- Local session setup now returns to the login screen if refreshed or reopened before the setup wizard is completed; only the initial Local session only entry passes the one-time local setup flag.

## [4.13.36-beta] - 2027-01-01

### Changed

- Login screen now uses the pulsing boot animation on its app icon, removes the version/update pill, and automatically applies available updates on load.

## [4.13.35-beta] - 2027-01-01

### Changed

- Scrubbed public legal and deployment docs of internal hosting/architecture details (provider names, production token-broker hostname, storage implementation and Worker setup hints) while keeping required privacy, security and contact disclosures; updated legal effective date to 1 January 2027.

## [4.13.34-beta] - 2026-12-31

### Fixed

- Deleting all data in Google Drive mode now disconnects the Drive session and returns to the login screen, matching local session mode.

## [4.13.33-beta] - 2026-12-31

### Changed

- Login version pill now links to the app repository with **GitHub ↗**, while the GitHub icon still links to the developer profile.

## [4.13.32-beta] - 2026-12-31

### Changed

- Moved the version/update pill on the login screen under the title inside the hero, matching the About dialog.

## [4.13.31-beta] - 2026-12-31

### Changed

- Login GitHub icon now links to the OneWildViktor developer profile.
- Added a GitHub developer-profile link to the About dialog footer, keeping the existing version/GitHub repo pill unchanged.

## [4.13.30-beta] - 2026-12-31

### Changed

- Removed the duplicate Privacy Policy and Terms of Service footer from the Backups & data overlay; legal links remain in the persistent site footer and on the login page.

## [4.13.29-beta] - 2026-12-31

### Changed

- Removed the tutorial option from the login screen and disabled tutorial mode in production builds; tutorial code and assets remain in the repo for future polish.

## [4.13.28-beta] - 2026-12-31

### Fixed

- Kept the boot icon pulse and update loading-bar animation running when Reduce Motion is enabled, so the progress bar no longer finishes instantly and looks static.

## [4.13.27-beta] - 2026-12-31

### Changed

- Moved the update loading bar directly beneath the pulsing app icon, centered like an Apple update screen.

## [4.13.26-beta] - 2026-12-31

### Changed

- Update feedback now reuses the pulsing app icon with a thin loading bar at the bottom, replacing the update card, spinner and version pills.

## [4.13.25-beta] - 2026-12-31

### Changed

- Simplified the boot screen to a larger pulsing app icon, removing the spinner and title.

## [4.13.24-beta] - 2026-12-31

### Fixed

- Replaced the blank footer-only start state with an immediate branded boot screen while the app loads.
- Pending update animations now appear before bootstrap finishes, so updates no longer briefly show a blank footer-first page.

## [4.13.23-beta] - 2026-12-31

### Fixed

- Connecting Google Drive from local session mode now checks for an existing Drive backup and, when local data exists, asks whether to keep this device’s data or restore the Drive backup before uploading anything.

## [4.13.22-beta] - 2026-12-31

### Changed

- Added Privacy Policy and Terms of Service links to the persistent footer shown on every app view, and removed the duplicate Settings footer.

## [4.13.21-beta] - 2026-12-31

### Fixed

- Connecting Google Drive from local session now immediately replaces the **Local only** pill with the backup status button, leaves local-only mode in place, and shows a **Connected to Google Drive** confirmation without refreshing.

## [4.13.20-beta] - 2026-12-31

### Changed

- Google Drive backup restores now skip the confirmation unless local data is more recent than the backup; when newer, a short prompt asks whether to proceed.

## [4.13.19-beta] - 2026-12-31

### Fixed

- Connecting Google Drive from local session mode now uses the in-app sign-in flow, uploads local data, and refreshes Backups & data without showing the regular login page.

## [4.13.18-beta] - 2026-12-31

### Changed

- Updated the backup restore password prompt to ask for the encryption password.
- Removed Import/Export from Backups & data in Google Drive mode; Delete all data now offers an Export backup option instead. Local session mode keeps Export/Import.

## [4.13.17-beta] - 2026-12-31

### Changed

- Decluttered Backups & data: encryption password first, simple Export/Import buttons, a compact local-only or Google Drive section, then Delete everything.
- Removed counters, header subtitle, Advanced disclosure, and extra descriptive copy from the backups overlay.

## [4.13.16-beta] - 2026-12-31

### Changed

- Replaced **Get started** with an About-style app logo and name hero, with a separated version/developer footer.
- Moved Privacy Policy and Terms of Service links outside the start-screen card, and replaced the GitHub text link with a GitHub icon.
- The version pill now becomes **Update available** when an update is detected; login-page updates use the shared in-app update flow instead of the old update dialog.

## [4.13.15-beta] - 2026-12-31

### Changed

- Simplified the Get started screen to **Login with Google**, **Local session only** and **Try the app first**, keeping a subtitle explanation only for trial mode.

## [4.13.14-beta] - 2026-12-31

### Changed

- Renamed the local option to **Use local storage only** and updated local-only wording to refer to local storage.
- Made both backup restore choices equal in weight and simplified the encrypted backup password dialog.
- Removed **Leave local only** and the Advanced collapsible from local-only mode so Connect Google Drive, encryption password, export/import and Delete all data are shown directly.
- **Delete all data** in local-only mode now returns to the start screen.

## [4.13.13-beta] - 2026-12-31

### Added

- Added **Leave local only** in Backups & data to return to the start screen.

### Changed

- Simplified the Get started screen with short subtexts under each option, removed the intro line and renamed the Google option to **Login with Google**.
- Moved the Google Drive backup restore prompt and password form into their own dialogs instead of extending the start screen.

## [4.13.12-beta] - 2026-12-31

### Fixed

- Linked the MIT License reference in the Terms of Service to the repository LICENSE file.

## [4.13.11-beta] - 2026-12-31

### Changed

- Updated the Privacy Policy and Terms of Service for Google Drive saved reports, automatic 14-week attachment expiry, folder names, pending pre-report backups, local session storage and multi-device coordination.

## [4.13.10-beta] - 2026-12-30

### Changed

- Updated the About dialog homepage link to use the OneWildViktor logo instead of a generic globe icon.

## [4.13.9-beta] - 2026-12-30

### Changed

- Redesigned the About dialog with a warm branded header, **Shop report generator** kicker, version/GitHub pill and developer footer.

## [4.13.8-beta] - 2026-12-30

### Changed

- Renamed the Preview page eyebrow to **Review & export**.

## [4.13.7-beta] - 2026-12-30

### Changed

- Removed the large page titles from Daily, Weekly, Preview and Settings headers.
- Renamed the Weekly orange eyebrow to **Weekly wrap-up**.

## [4.13.6-beta] - 2026-12-30

### Changed

- Restored the Daily page heading and removed the smaller duplicate **Week at a glance** title inside the week card.

## [4.13.5-beta] - 2026-12-30

### Changed

- Removed the duplicate Daily page heading, leaving the **Week at a glance** card title.

## [4.13.4-beta] - 2026-12-30

### Changed

- Updated the Backups & data summary to “You have X days, X weeks and X events logged.”

## [4.13.3-beta] - 2026-12-30

### Changed

- Replaced the top offline banner and Reconnect button with a fixed bottom connection status: red while offline with an infinite loading bar, then green **Reconnected** for 2 seconds with a reverse countdown bar.

## [4.13.2-beta] - 2026-12-30

### Changed

- Weekly report sections no longer open on weeks older than 10 days; tapping one shows the edit-lock warning and returns to the top. Lock icons replace the expand chevrons.

## [4.13.1-beta] - 2026-12-30

### Fixed

- **Add previous week totals** now appears whenever any of the previous 12 weeks for the selected week is missing data, even when older weeks exist. It stays hidden when all previous 12 are present and only the current week is missing.

## [4.13.0-beta] - 2026-12-30

### Changed

- Reports now save to Google Drive automatically after generating whenever Drive is connected; the Settings option was removed.
- Renamed the Google Drive backup folder to **VSR Backups**, with **Saved reports** stored inside it. Existing legacy backup folders are renamed automatically.
- Removed the **Show previous weeks always** setting. **Add previous week totals** only shows while fewer than 13 weeks exist in total and a previous week is missing; if only the current week is missing its total, it stays hidden.
- Edit-lock warnings now jump immediately back to the top of the page so the message is always visible.

## [4.12.2-beta] - 2026-12-30

### Changed

- Locked entries older than 10 days are now paler in Daily and Weekly, with add, edit and delete controls removed so read-only status is clear.

## [4.12.1-beta] - 2026-12-30

### Changed

- Edit-lock warnings now auto-focus, dismiss after 2 seconds without a Dismiss button, and show a reverse countdown bar.

## [4.12.0-beta] - 2026-12-30

### Changed

- Removed the manual old-image deletion option from Settings.
- Attachments 14 weeks or older are now deleted automatically; entries keep their data and show an explanatory placeholder that still opens when clicked in Preview and PDFs.

## [4.11.0-beta] - 2026-12-30

### Added

- Added a 10-day edit lock: daily entries and weekly report data older than 10 days are read-only, while the previous-week totals dialog stays editable. Trying to edit shows the lock message.
- Added **Delete image files older than 13 weeks** under Previous week totals in Settings. It removes old receipt and attachment images while keeping all data, totals and report text.
- Added **Save report to Drive after generating** in Settings when connected to Google Drive. PDFs are saved in the “Saved reports” folder.

### Changed

- Report filenames now follow the date-first `YYYY-MM-DD-weekly-report-<store>.pdf` convention.
- Removed the redundant **Open PDF** action; reports can be downloaded from the report-ready dialog.

## [4.10.2-beta] - 2026-12-30

### Changed

- Removed the duplicate Cancel action from the G4S collection dialog and previous-week totals dialog; use the X to close.

## [4.10.1-beta] - 2026-12-30

### Fixed

- G4S tutorial now waits for the highlighted **Save collection** button after the receipt is attached before moving on to Preview.

## [4.10.0-beta] - 2026-12-30

### Changed

- Replaced the Weekly incomplete-week checkbox with an **Add previous week totals** button and overlay for entering missing week totals. The button shows while fewer than 13 weeks are recorded and hides once 13 weeks are available.
- Added the **Show previous weeks always** setting to keep the previous-week totals button visible at any time.
- Replaced the incomplete-week wording in Preview with total-only wording.

## [4.9.0-beta] - 2026-12-30

### Changed

- Refined the tutorial: removed the extra Next step, made G4S read-only with automatic fake-receipt save, blocked outside interaction until completion, and fixed Preview bottom navigation.
- Removed the Weekly section filters and “Saved automatically” label.

## [4.8.1-beta] - 2026-12-30

### Changed

- Removed the redundant Trial mode subtitle from the top bar.

## [4.8.0-beta] - 2026-12-30

### Changed

- Improved the guided tutorial: weekly Reasons is auto-scrolled into view, report sections are editable, G4S covers day, amount and receipt in three steps, and Preview replaces Generate with an exploration card until returning to the top.

## [4.7.3-beta] - 2026-12-30

### Changed

- Removed the redundant Cancel button from the PDF encryption dialog.

## [4.7.2-beta] - 2026-12-30

### Fixed

- Generating a report no longer uploads another backup when the current data is already backed up.

## [4.7.1-beta] - 2026-12-30

### Changed

- Removed the redundant Close button from the report-ready dialog.

## [4.7.0-beta] - 2026-12-30

### Changed

- Switched the project licence to MIT and replaced commercial licence terms with a commercial/deployment-hire note.

## [4.6.2-beta] - 2026-12-30

### Changed

- Added coverage for update, backup and mode states, and kept backups off in trial mode.

## [4.6.1-beta] - 2026-12-30

### Changed

- Removed the Check for updates control from About.

## [4.6.0-beta] - 2026-12-30

### Added

- Animated update confirmation showing the previous and new version, then success, auto-dismissing after a second.

## [4.5.2-beta] - 2026-12-30

### Changed

- Added a visible “Update available” label to the top-right app update button.

## [4.5.1-beta] - 2026-12-30

### Changed

- Removed the mode note from the final onboarding tour step.

## [4.5.0-beta] - 2026-12-30

### Changed

- Removed bottom notification toasts and moved errors inline or into a dismissible banner. App updates now appear on the top-right circle as a download button instead of a top banner.

## [4.4.2-beta] - 2026-12-30

### Changed

- Updated the post-onboarding tour to point to the Backups & data button and removed the password mention from Settings.

## [4.4.1-beta] - 2026-12-30

### Changed

- Reordered the start screen options: Google Drive and local-only first, then sample trial mode.

## [4.4.0-beta] - 2026-12-30

### Changed

- Backups & data now opens as an overlay from the top-right button, with local-only mode showing the same section. Trial mode no longer shows the section.

## [4.3.4-beta] - 2026-12-30

### Changed

- Replaced the backup status text pill with a coloured circular indicator and rotating progress icon.

## [4.3.3-beta] - 2026-12-30

### Changed

- Clicking the backup status pill jumps directly to Backups & data in Settings.

## [4.3.2-beta] - 2026-12-30

### Changed

- Top-bar backup status now shows when a backup is due, in progress, completed, or last backed up.

## [4.3.1-beta] - 2026-12-30

### Changed

- Clarified local-only wording and simplified the start screen.

## [4.3.0-beta] - 2026-12-30

### Added

- Local-only mode with automatic backups off and a Local only button to connect Google Drive later.

## [4.2.2-beta] - 2026-12-30

### Fixed

- `.well-known` files are no longer intercepted by the app’s service worker.

## [4.2.1-beta] - 2026-12-30

### Changed

- Cross-device locking now uses instant WebSocket push, with HTTP fallback.

### Fixed

- PDF: Sickness stays with the preceding sections when it fits.

## [4.1.3-beta] - 2026-12-30

### Fixed (v4.1.1-beta → v4.1.3-beta)

- Fixed cross-device locking, faster lock checks, Safari update checks, and logout signing out other devices.

## [4.1.0-beta] - 2026-12-30

### Added

- Same-device tab protection and cross-device Drive conflict prompts with active-device locking and takeover.

## [4.0.1-beta] - 2026-12-30

### Added (v4.0.0-beta → v4.0.1-beta)

- Guided tutorial and trial mode, 500-character report text fields, and About/UI polish.

## [3.1.22-beta] - 2026-12-30

### Changed (v3.1.18-beta → v3.1.22-beta)

- Updated refund totals and PDF Events & Refunds layout.

## [3.1.17-beta] - 2026-12-30

### Fixed (v3.1.11-beta → v3.1.17-beta)

- Fixed Google Drive sign-in on Safari/iOS and added update prompts for stale versions.

## [3.1.10-beta] - 2026-12-29

### Changed (v3.1.3-beta → v3.1.10-beta)

- Settings and About polish, including password reveal and update controls.

## [3.1.2-beta] - 2026-12-29

### Changed (v3.1.0-beta → v3.1.2-beta)

- Added multi-option Till events, in-app update prompts, and clearer event counts.

## [3.0.2-beta] - 2026-12-29

### Added (v3.0.0-beta → v3.0.2-beta)

- Google Drive backups, restore and delete controls, and the Report ready dialog.

## [2.5.9-beta] - 2026-12-29

### Added (v2.5.1-beta → v2.5.9-beta)

- Setup backup import, G4S appendix, legal pages, and report polish.

## [2.5.0-beta] - 2026-12-28

### Added

- Theme setting, setup wizard, auto-saved settings, and safer data controls.

## [2.4.1-beta] - 2026-12-28

### Added (v2.4.0-beta → v2.4.1-beta)

- First-run tour, changelog overlay, Daily default view, and mobile fixes.

## [2.3.0-beta] - 2026-12-28

### Added

- Edit overlays, inline password setup, showcase reports, and PDF cleanup.

## [2.2.0-beta] - 2026-12-28

### Added

- Redesigned Daily workspace and added structured sickness, labour cost, and G4S collection.

## [2.1.0-beta]

### Added

- Initial release: daily summaries, weekly reports, refunds, backups, and PDF export.
