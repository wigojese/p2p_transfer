# Changelog

## 2026-12-12
- Stage 15: release preparation (nothing deployed, published, signed or bought). New: `deploy/server.mjs` (site plus signaling, headers), `deploy/Dockerfile` (not built), `deploy/.env.example`, `docs/release/` (configuration, hosting, installer/signing/updates, privacy and terms drafts, user guide, release checklist), `e2e/release.mjs`. A release build of the app now fails to compile without `PASSAGE_SITE`.
- Stage 14: security and quality review. New: `docs/SECURITY_REVIEW.md`, `docs/SECURITY_LIMITATIONS.md`, `e2e/review.mjs` (three engines, accessibility of 39 screens), `e2e/perf.mjs` (speed and memory), `tests/hostile.rs` (35 hostile names created for real). Fixed: nearby list limited to 20, names from the network lose direction-changing characters. Open: speed (13 to 19 MiB/s, about 94 small files a second), Firefox and Safari not tested.
- Stage 13: the Windows app receives (from a link or a device nearby), sends on one network with no server, and finds nearby devices with mDNS. Browser to Windows app also works. Stage 12 committed locally (e725013), not pushed.
- Stage 12 approved by the user (committed e725013, pushed): recipient key and proof, reconnect, a page that keeps its place after reload or closed tab, the Windows sender carrying on after being killed (protected state file), test-only fault switches, failure-mode tests, size ladder to 10 GiB. Fixed the signaling server closing a sender's socket after 10 s, and Pause/Cancel falling below the fold.

## 2026-12-11
- Stage 11 approved, committed and pushed (fb7fc38). Start at sign-in tested in the debug build: entry written, agent started from it stayed up, entry removed. Stage 12 started.
- Stage 11: the Windows app sends files to a browser through a background agent that outlives its window; history, settings, tray and notifications.
- Stage 10 approved, committed and pushed.
- Stage 10: files and folders go from browser to browser, checked block by block and written straight to the chosen folder.
- Step 9A: browser resume and Windows background experiments, Syncthing comparison, proposed agent design. No product code.
- Stage 9: signaling server, protocol package, browser and Rust connection code, connection tests. Two devices connect; nothing is sent.
- Stage 8 approved, committed and pushed.
- Stage 8: sending and receiving screens with marked sample data; privacy, Windows app and compatibility pages.
- Stage 7 approved, committed and pushed.
- Stage 7: landing page with the interactive 40px grid, file and folder selection, and sideways travel.
- Stage 6 scaffold: web app, desktop shell, shared UI package, Rust workspace, lint, format and tests.
- Crossing chosen; design system rewritten for it.
- Stage 6 opened with three design samples (Tiles, Crossing, Folio).
- Stage 5 approved.
- Stage 5: clickable screen prototype, design system and UX flows; prototype sources moved into the project.
- Stage 4 approved with D5 to D7.
- Stage 4: threat model and architecture written; altered certificate fingerprints shown to be rejected.
- Stage 3 approved with webrtc-rs; first commit of the project files.
- Stage 3 experiments in `poc/`: browser and desktop senders to Chrome up to 10 GiB, flow limit and resume tested; real-folder save and forced-close tests done.
- Stage 2 approved; connected the GitHub repository; Rust installed; Stage 3 started.
- Added design prototypes; direction D approved.
- Initialised the Git repository and installed the `handoff` skill.
- Technical research written; requirements decisions D1 to D4 recorded.
- Saved the original instruction and drafted the project brief, requirements and decisions.
