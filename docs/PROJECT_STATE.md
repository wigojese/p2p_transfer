# Project state

Updated 2026-12-12. Check the code and files before trusting this.

**Current stage:** 13 (additional transfer modes), built and waiting for the user's approval. Stage 12 is approved and committed locally as e725013; **not pushed**. Stage 13 is **not committed**.

| Stage | Status |
|---|---|
| 0 Audit | Approved |
| 1 Requirements | Approved |
| 2 Research | Approved |
| 3 Proofs of concept | Approved |
| 4 Threat model and architecture | Approved |
| 5 UX and visual direction | Approved |
| 6 Scaffold and design system | Approved (Crossing) |
| 7 Landing page and hero | Approved |
| 8 Sending and receiving interface | Approved |
| 9 Signaling and connection | Approved |
| 9A Background agent research | Approved |
| 10 Browser transfer engine | Approved |
| 11 Windows app | Approved |
| 12 Large files and resume | Approved, committed e725013, pushed |
| 13 Additional transfer modes | Approved 2026-12-12, committed f6f62a2, pushed |
| 14 Security hardening and QA | Approved, committed 8982a8e, pushed |
| 15 Release preparation | Approved 2026-12-12, committed, pushed |
| All others | Not started |

**Implementation:** the website transfers files and folders between two browsers (installed Chrome and Edge, one computer): 4 GiB tested into the browser's private storage, 1 GiB into a real folder. The Windows app sends to a browser, keeps going with its window closed, and lists past transfers (debug build, one computer, native 1 GiB). A dropped connection, a quit or a restart ends the transfer. Commands: [../README.md](../README.md). Throwaway experiments in `poc/` (results in [../poc/README.md](../poc/README.md)).

**Next action:** all 15 stages are built and approved. What remains before a public release is in [release/RELEASE_CHECKLIST.md](release/RELEASE_CHECKLIST.md): decisions, two-computer tests, signing, hosting, legal review. No further stage is defined.

**Stage 14 result (2026-12-12):** review done, two issues fixed and tested (nearby list limit, direction characters in names), 0 known vulnerabilities in 820 dependency versions (one unmaintained notice for a crate that is not built), 35 hostile file names stay inside the folder, accessibility checks of 39 screens pass, Chrome and WebKit(Playwright, no WebRTC) load the site with the policy enforced. Open: speed (13 to 19 MiB/s large files, about 94 small files a second, cause unknown), Firefox and Safari not tested, no screen-reader pass, nothing across two computers, no outside crypto review.

**Stage 12 plan (decided 2026-12-11; scope: desktop sender to browser receiver, the browser sender gets no reconnect):**
1. Recipient key and proof. Control messages `key {k}` (recipient to sender after `approved`), `challenge {n}` (sender, on every new connection once it holds a key), `proof {r, mac}`, `verified {mac}`, then `resume {id, file, offset, epoch}`. MAC = HMAC-SHA256(key, label, both DTLS fingerprints, n, r), one label per direction. Shared vectors in `test-vectors/`.
2. Reconnect with both sides running: the sender keeps its signaling registration after approval, accepts a new `hello` once it holds a key, replaces the holder only after a valid proof, reuses the manifest id, restarts the pump at the resume point (re-hashing the earlier part of that file so the fingerprint matches; also detects a changed source). The receiver reconnects by itself and resumes from its last verified block.
3. Recipient returns after a reload or closed tab: state in IndexedDB (id, manifest, key, folder handle, saved files, block hashes). Pieces choice for files over 4 GiB; warning before closing.
4. Sender restart: per-transfer state file written beside and renamed over, secrets protected with Windows DPAPI, deleted on completion, revocation or 7 days idle. Updates the privacy text and threat model.
5. Test-only fault switches (debug builds only, through `test_setting`, covered by the rules test): drop the connection, limit bandwidth, add latency, corrupt a block. Then the size ladder: real files up to about 10 GB; larger sizes only with a sparse source and a recipient that verifies and discards, labelled as such.
User decisions: no virtual disk, no firewall rules or tools, no computer restart test; drive disconnection, low disk space and restart are reported as not tested.
**Stage 12 result (2026-12-12):** all five steps done. Recipient key and proof; reconnect after a drop (both sides running); a page that keeps its place (option B pieces, `later` message, IndexedDB `passage-kept`) carries on after reload or closed tab, and "Stop here" cleans up; the desktop agent carries on after being killed (DPAPI-protected state file, deleted when the transfer ends; a deliberate Quit still tells the recipient and deletes it); test-only fault switches. Also fixed: the signaling server closed a registered sender's socket after 10 s (role was read before `register` finished), which caused the 15 s handshake failures; Pause and Cancel now stay in view in a short window. Not tested, by the user's decision: files over 10 GB, drive disconnection, low disk, computer restart. Size ladder: 1 GiB random (16 to 18 MB/s, sender 80% of one core, 18 MiB), 10 GiB of zeros (18.9 MB/s, sender 20 MiB, byte-checked); 10 GiB random failed three times at the handshake before the server fix and has not been rerun. Latest runs: unit 89, rust all, native 28/28, connect 14/14, browser-sender transfer 12/12, desktop 9/10 in one full run (window-killed case timed out once at a 30 s wait, passed alone twice, cause not found). Known: a recipient tab that is reloaded with "Keep my place" off can leave an empty placeholder file; the 7-day lapse of a waiting sender restarts at each agent start and abandoned IndexedDB records never expire (no stored timestamp is checked); the desktop sender's `Quit` is final by design; a link nobody used yet is not kept across a restart; permission loss and a changed destination folder after a return are untested.

**Windows app, tested after approval (2026-12-11):** turning start at sign-in on writes the per-user "Passage Agent" entry, an agent started from that entry stayed up past the 30 s idle limit, and turning it off removed the entry. The "files are saved" notification did not appear at first (the Tauri notification plugin discarded the error); after calling the notification library directly from a thread of its own, the user saw it appear (debug build, run from the project folder, shown under PowerShell's name; an installed app gets its own name in Stage 15).

**Unchecked in the Windows app:** stay awake, drag and drop, the Windows file dialog, release build behaviour, another Windows account.

**New requirement (2026-12-11):** persistent background agent, [BACKGROUND_AGENT.md](BACKGROUND_AGENT.md). It conflicts with per-file browser resume. Step 9A before Stage 10 is approved.

**Open:** hosting not chosen; test hardware unconfirmed; nothing tested between two computers. See [TECH_RESEARCH.md](TECH_RESEARCH.md).

**Toolchain (checked 2026-12-11):** Rust 1.100.1 MSVC on `D:\rust` (a test program compiled and ran), Visual Studio Community 2022 with C++ x64 tools, Windows SDK 10.0.26100. CMake not installed. Free space before the Rust install: C: 30.9 GB, D: 54.4 GB. The project path contains a space.

**Stage 13 result (2026-12-12):** the Windows app receives (from a link, or from a device nearby), sends on one network with no server, and finds nearby devices with mDNS; a browser sender also reaches the Windows app. New in `transfer-core`: `receiver.rs`, `store.rs`, `paths.rs` (Rust port of the name rules, same shared vectors, six cases added), `lan.rs` (local signaling hub and mDNS). The receiver reconnects while the program runs, never replaces a file, writes under a temporary name and moves into place after the fingerprint passes. LAN mode makes the code comparison mandatory on both sides. The sender now reports Saved when the recipient's goodbye overtakes its own report. Runs: `npm run check` (95 unit), `check:rust` (fmt, clippy, tests), receive 13/13, native 28/28, connect and browser-sender transfer pass, desktop 13/13. Everything ran on **one computer**; nothing was tested across two computers or two networks, with a real Windows Firewall prompt, or on a router that blocks mDNS. Known limits: a receiver that is killed leaves a placeholder and a `.passage-part` file; a receive does not carry on after the program stops; disk-full and folder trouble end a native receive (no retry or skip); a nearby send cannot be carried on after a restart; trusted devices not built.

