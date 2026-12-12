# Changelog

## 2026-12-12
- Stage 13: the Windows app receives (from a link or a device nearby), sends on one network with no server, and finds nearby devices with mDNS. Browser to Windows app also works. Stage 12 committed locally (e725013), not pushed.
- Stage 12 approved by the user (not yet committed): recipient key and proof, reconnect, a page that keeps its place after reload or closed tab, the Windows sender carrying on after being killed (protected state file), test-only fault switches, failure-mode tests, size ladder to 10 GiB. Fixed the signaling server closing a sender's socket after 10 s, and Pause/Cancel falling below the fold.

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
