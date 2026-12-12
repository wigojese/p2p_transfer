# Security and quality review (Stage 14)

2026-12-12. The review of the code as it stands after Stage 13. Method: reading the code against the threat model, searches for risky patterns, an advisory-database check of every dependency, new automated tests, and measurements. An issue is marked **Resolved** only when a test that ran shows it. What stays open is in [SECURITY_LIMITATIONS.md](SECURITY_LIMITATIONS.md).

Status words: **Resolved** (fixed, with a test that ran), **Checked** (reviewed or tested, nothing to change), **Open** (found, not fixed), **Not tested**.

## 1. Findings

| # | Area | Finding | Status |
|---|---|---|---|
| F1 | Nearby discovery | The list of nearby senders had no limit; a device on the network could announce thousands and grow the agent's memory and the screen's list. | **Resolved.** Limit of 20, refreshing a listed device still works. Test `a_flood_of_announcements_cannot_grow_the_nearby_list` (1000 announcements, 20 kept). |
| F2 | Nearby discovery | A device's name could contain characters that reverse or hide text (for example U+202E). Control characters were removed, these were not. | **Resolved.** Removed with the control characters. Test `a_name_from_the_network_cannot_hide_or_reverse_text`. |
| F3 | Speed, many small files | 1500 files of 4 KiB took 16 s (about 94 files a second, 0.4 MiB/s) in the optimised build, on one computer. Creating the files alone, with the same steps (placeholder, temporary file, rename), takes 3.5 s here, so most of the time is in the transfer, not the disk. | **Open.** Cause not found. Not fixed in this stage because a change to per-file handling touches the protocol timing; needs profiling first. |
| F4 | Speed, large files | 13.5 to 19.4 MiB/s for 64 and 256 MiB over the loopback address (optimised build), 3.8 MiB/s in a debug build. Matches the 16 to 19 MB/s seen in Stage 12. | **Open.** Cause unknown (recorded since Stage 3). The debug build must not be used to judge speed. |
| F5 | Dependencies | The advisory database lists `chrono` as unmaintained (RUSTSEC-2026-0543). | **Checked.** It is in `Cargo.lock` only because `serde_with` lists it as an optional feature. `cargo tree --target all --all-features -i chrono` reports it is not in the build. No action. |

Nothing else needed a change. In particular, the following were reviewed and found sound as built (details in section 3).

## 2. What was run

| Check | Result |
|---|---|
| `npm audit` (all packages, including development) | 0 vulnerabilities |
| Advisory database (OSV) query of every Cargo.lock and package-lock.json version, 820 packages | 1 hit: F5 above |
| `e2e/review.mjs`: built site in Chrome, Firefox, WebKit | Chrome and WebKit ran, Firefox could not be driven (see section 4); 9 of 9 checks that ran passed |
| `e2e/review.mjs`: accessibility, 39 screens | Passed (including a control that plants faults and must be caught) |
| `e2e/perf.mjs`: speed and memory, native sender and receiver | 3 transfers byte for byte; numbers in section 5 |
| `crates/transfer-core/tests/hostile.rs`: 35 hostile names created for real | Passed |
| Unit tests F1 and F2 | Passed |

The full regression run (unit, Rust, browser, native, receive, desktop) is listed in the Stage 14 report and in PROJECT_STATE.

## 3. Review by area

**Authentication.** Passage has no accounts. A sender is proven by an owner token (32 random bytes; the room name is a hash of it, so only the owner can re-register). A recipient is proven by the invitation secret (16 random bytes) which seals every signaling message. Checked: token and room shapes are validated before use; failed joins are counted per address (10 a minute); a replaced sender is told `closed`. **Checked.**

**Session security.** Returning recipients prove possession of a 32-byte key with HMAC bound to role, both certificate fingerprints and fresh values from both sides, one label per direction. New recipients use commit-then-reveal and a six-digit code over both fingerprints. The code has a bias of about 0.0002 percent (2^32 mod 10^6), which does not matter. Replays of `hello` yield an offer nobody can complete. **Checked.**

**Cryptographic implementation.** Standard primitives only, from WebCrypto and `ring`; random 12-byte AES-GCM nonces on keys that seal a few messages each (far from any limit); additional data binds version, room and direction; comparison of proofs uses the browser's own verifier. Shared test vectors keep the TypeScript and Rust versions identical. The webrtc-rs rule (never turn on `with_disable_certificate_fingerprint_verification`) is enforced by `tests/rules.rs`. **Checked. Outside review still needed.**

**Dependency audit.** Section 2.

**Frontend security.** No `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `document.write` in application code; no `localStorage`; `sessionStorage` holds the invitation for a reload (accepted, limitations section 3). The production page's policy: `default-src 'none'`, scripts from the site only (plus WebAssembly), `base-uri 'none'`, `form-action 'none'`, trusted types required. The test injects an inline script into the built page in Chromium and WebKit and it is refused. Referrer policy is `no-referrer`. **Checked.** The desktop window's policy is the same without `'wasm-unsafe-eval'`, and `connect-src` is only the app's own channel; the window has no plugin permissions.

**Rust security.** The only `unsafe` is in `win.rs` (Windows calls, each with a reason beside it). `unwrap`/`expect` in non-test code: 23, all on locks, on lengths already checked (`take` checks the frame size before slicing), or on values that cannot fail; none on network input. The local pipe: one per sign-in, access list holding only that session's logon SID, remote clients refused, creation fails if the name exists, the connecting program is compared with the running one. Messages over 8 MiB or unknown end the connection. **Checked.** Not tested: another user or program trying to connect.

**Filesystem permissions.** The state file is in the user's own application-data folder and protected with DPAPI. The receiver writes only inside the folder chosen in the native dialog (the page cannot send a path); never replaces a file; removes a temporary file on trouble. **Checked.**

**Path traversal.** The shared vectors (11 cases, both languages) and the new `hostile.rs` test: 35 names (`..\`, absolute and UNC paths, drive letters, reserved device names, alternate data streams, trailing dots and spaces, control characters, right-to-left override, names differing only in case or normalisation, 400-character names, 300-character folder names, emoji) are planned, every planned file is created for real in a fresh folder, all end up inside the folder, a file placed next to the folder is untouched and nothing else appears beside it. No defect found. **Checked.**

**Invitation expiry and revocation.** Existing browser tests: a revoked link shows "Link revoked"; a link past 24 hours (browser clock moved) shows "This link expired". The desktop app's expiry is 24 hours in code; a full day was not waited for. The signaling server holds a sender's room at most 8 days and drops idle hellos after 10 s. **Checked.**

**Network failure handling.** Covered by the Stage 12 and 13 tests: dropped connection reconnects and resumes byte-identical, killed sender, killed receiver, corrupt block retried, sender restart, signaling unreachable. Not run again as new tests in Stage 14. Not tested: real networks, disk full, drive removal, restart (by decision).

## 4. Browser compatibility

| Browser | Result |
|---|---|
| Chrome (installed) | Site loads, policy enforced, no console errors; the receive page offers saving to a folder. Full transfers pass in Stage 10 to 13 tests. |
| Edge (installed) | Used as the second browser in the connection tests. |
| WebKit (Playwright build for Windows) | Loads, policy enforced, no errors. This build has no WebRTC and no folder picker; the receive page says "Open this link in Chrome or Edge". That is the correct message for a browser that cannot save to a folder. This is **not** a test of Safari. |
| Firefox (installed Playwright build) | **Not tested.** The installed build is older than this version of Playwright expects; even a blank page could not be driven. Downloading a matching build was not done (it needs a download). |

## 5. Performance and memory (one computer, loopback, optimised build)

| Transfer | Time | Speed | Sender peak | Receiver peak |
|---|---|---|---|---|
| 1 file, 64 MiB | 4.7 s | 13.5 MiB/s | 31 MiB | 19 MiB |
| 1 file, 256 MiB | 13.2 s | 19.4 MiB/s | 28 MiB | 15 MiB |
| 1500 files of 4 KiB (6 MiB) | 16.0 s | 0.4 MiB/s (94 files/s) | 15 MiB | 13 MiB |

Memory is the working set read every 100 ms, so a short spike could be missed. Memory did not grow with the file: four times the data, the receiver's peak did not rise (by -4 MiB). Browser memory was not re-measured in this stage (Stage 3 measured the sender at about 107 MiB for a 10 GiB file).

## 6. Production headers for the website (Stage 15)

The page carries its policy in a `<meta>` tag. Some protections only work as response headers and the host must send them:
`Content-Security-Policy` (with `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Strict-Transport-Security`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy` limiting everything not used, and `Cache-Control: no-store` for the receive page. Not set or tested yet because no host is chosen.

## 7. Accessibility, as far as a script can tell

For all 39 screens of the preview: every visible button, link and input has a name; one main heading each; page language and main landmark present; no image without alt text; contrast of every drawn piece of text at least 4.5 to 1 (3 to 1 for large text; disabled controls excluded); pressed targets at least 24 by 24 px; every focusable control shows a focus ring; no sideways scrolling at 320 px wide or at 200 percent zoom of a 1280 px window; with reduced motion asked for, no animation runs forever. The check itself was shown to catch planted faults. **A person using a screen reader or voice control has not tried it.**
