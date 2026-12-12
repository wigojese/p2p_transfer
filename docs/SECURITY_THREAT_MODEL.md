# Security threat model

Stage 4, 2026-12-11. Status: **approved**. It was written before any product code; the status words say what has since been built or tested. The components and flows it refers to are in [ARCHITECTURE.md](ARCHITECTURE.md).

Status words: **Tested** (shown by an experiment or an automated test), **Designed** (specified, not built), **Open** (needs a check), **Accepted** (a risk we keep and disclose).

## 1. Goals and non-goals

Protect: file contents, names and sizes; the recipient's disk; the sender's other files; the invitation.

We do **not** claim: anonymity (peers see each other's IP address); protection on a computer that is already compromised; protection from a website that serves altered code to a browser user; that a received file is safe to open.

## 2. Trust boundaries

| Party | Trusted for | Not trusted for |
|---|---|---|
| Sender's computer and app | The files it offers | Writing anywhere on the recipient's disk |
| Recipient's computer and browser | Saving what it accepts | Choosing which sender files are read |
| Website host | **Serving honest code** to browser users | Anything else |
| Signaling server | Passing messages on, availability | Reading, altering or creating them |
| STUN server | Telling a device its public address | Anything else |
| Network | Nothing | |
| App used to share the link (chat, email) | **Not disclosing the link** | |

## 3. Peer authentication

The invitation link is `https://<site>/r#1.<roomId>.<secret>`. Everything that matters is after `#`, which browsers do not put in requests to web servers.

- `secret`: 16 random bytes (128 bits).
- `ownerToken`: 32 random bytes, known to the sender only. `roomId` = first 16 bytes of SHA-256(`ownerToken`).

Two links in one chain, both required:

1. **The secret authenticates the connection details.** Every signaling message, including each side's DTLS certificate fingerprint, is sealed with a key derived from the secret. A server or network attacker without the secret cannot swap a fingerprint. **Built and tested** (Stage 9, both implementations).
2. **The transport enforces the fingerprint.** DTLS only completes with the certificate named in the message. **Tested** for webrtc-rs 0.21.3 with Chrome 158: altering the answer or the offer ended in `failed`; a removed fingerprint was refused by the library when reading the description (`ErrSessionDescriptionNoFingerprint`). In all three no channel opened and no bytes moved; untouched runs before and after passed.

webrtc-rs turns ordinary certificate verification off and relies on its fingerprint check alone. **Rule:** product code must never call `with_disable_certificate_fingerprint_verification`; a tampered-fingerprint test stays in the test suite (`crates/transfer-core/tests/connection.rs`; the ban is checked by `tests/rules.rs`). A refused description must end that session only, never the app (the test program exited).

## 4. Cryptographic protocol

Standard primitives only: HKDF-SHA-256, AES-256-GCM, HMAC-SHA-256 (WebCrypto in browsers; `ring` in Rust, already a dependency of webrtc-rs). File data is protected by WebRTC's DTLS. The way they are combined here is ours and **should have an outside review before public release**.

- Two keys from the secret, one per direction: HKDF(ikm = secret, salt = roomId, info = `passage/1 s2r` or `passage/1 r2s`).
- Sealed message: version byte, 12 random bytes, AES-GCM ciphertext. Additional data: version, roomId, direction.
- Signaling, fresh for every connection and reconnection:
  1. Recipient: `hello` {supported versions, recipient nonce}
  2. Sender: `offer` {chosen version, both nonces}, then `answer` and `candidate` messages carrying the sender nonce
- Messages with an unknown nonce are dropped. A replayed `hello` yields an offer nobody can complete; unfinished connections are limited.

**Inside the open channel, before anything about the files.** "Fingerprints" means both DTLS certificate fingerprints of this connection.

- **Returning recipient** (built in Stage 12: after a dropped connection, a reload or closed tab with "Keep my place", and a sender restart; the browser sender cannot be returned to): each side proves it holds the recipient key with HMAC over its role, both fingerprints and fresh random values. A new connection replaces a healthy one only after this succeeds.
- **New recipient, when approval is on:** commit, then reveal.
  1. Sender sends SHA-256 of a random value `s`.
  2. Recipient sends a random value `r`.
  3. Sender reveals `s`; the recipient checks it against step 1.
  4. Both show 6 digits taken from SHA-256 of a label, both fingerprints, `s` and `r`.

Because neither side can choose its value after seeing the other's, someone in the middle has about a one in a million chance of making the codes match. **This only works if the two people actually compare the codes** by voice or another channel.

Alternatives not chosen: signing only the descriptions with HMAC (same effort, leaves addresses readable by the server); a Noise handshake over the data channel (less mature in browsers); a PAKE with a short spoken code (needed only if people must type codes).

## 5. Invitation security, expiry and recovery

- **Guessing:** 128-bit secret and room ID; the server also rate limits.
- **Opening the link does nothing by itself.** No connection is made until the person presses **Connect**, so link previews and scanners cannot use it up.
- **One recipient (D4).** On approval (or on first connection when approval is off), the recipient creates a 32-byte recipient key and sends it over the encrypted channel. From then on the invitation answers only to proof of that key. The browser stores it as a non-extractable key. (Not built; Stage 12. Until then the first recipient holds the link for as long as the sender runs.)
- **Sender approval (D5):** on by default, with the 6-digit comparison of section 4. **No file names or sizes are sent until the sender approves.** The cost: the sender must be at the computer when the recipient connects. With approval off for an invitation, whoever opens the link first gets the files.
- **Expiry:** not accepted within 24 hours (D3): refused. Once accepted, the 24 hours no longer apply; it stays resumable until done or cancelled, and lapses after 7 days without activity (D6).
- **Revoke:** the sender stops answering and closes any connection. Data already received stays with the recipient.
- **Sender restart:** secret, owner token and recipient key are kept in the local database, encrypted with Windows DPAPI for the current user, and deleted on completion, revocation or lapse. Browser senders keep them in memory only.
- **Recipient reload:** the page removes the `#` part from the address bar and keeps the secret in `sessionStorage`. After closing the tab, the recipient clicks the original link again.

## 6. File integrity

Built in the browser (Stage 10); a damaged block was resent and the file arrived identical (tested). Resume checks are Stage 12.

- Files are split into 1 MiB blocks. The sender sends each block's BLAKE3 hash; the recipient checks it **before writing**, and asks again for a bad block.
- A file's fingerprint is BLAKE3 over a domain label, the size and the list of block hashes. Neither side must re-read finished data after a restart. It is not the same value as `b3sum` of the file.
- **"Verified"** means received data matched. **"Saved"** appears only after the browser's `close()` succeeds. Saved files are not read back from disk by default.
- **Changed source:** size and modification time are checked when a file is opened, when it ends and on resume, and the last confirmed block is re-hashed on resume. A change stops that file. (These checks are Designed. A browser sender relies on the browser refusing to read a changed file, tested for a change made before reading.) An edit preserving size and time, in data already sent, goes unnoticed. **Accepted.**
- This detects corruption. It does not prove the sender is honest.

Matching BLAKE3 results between Rust and the browser: **Tested**.

## 7. Local filesystem access

**Sender**
- Reads only what was picked through a native dialog or drop, handled in Rust. The interface never passes a path to the engine.
- Does not follow symbolic links or junctions inside folders (junction **tested**). Hidden system files inside a folder are left out and counted.
- A file that changed or cannot be read is not sent (**tested**: changed and locked files).
- The recipient refers to files by number in the manifest; offsets are range checked. No path ever comes from the recipient.

**Recipient** (a hostile sender is assumed)
- Paths arrive as lists of name segments, never as one string. Rejected or renamed: `.`, `..`, separators, drive letters, control characters, `< > : " | ? *`, Windows reserved names (with or without extension), trailing dots or spaces, segments over 240 units, depth over 32. **Built** (Stage 10), with shared test cases.
- Names that collide ignoring case or after Unicode NFC normalisation get a suffix. Existing files are never overwritten (**tested**). Names the browser refuses are skipped.
- Limits: 100,000 files, a capped manifest, and no more bytes than each declared size.
- Total size is shown before accepting. Files that can run code get a warning. (Size and warning built.)
- After a crash, an empty target file and a `.crswap` file with unencrypted partial data remain (**Tested**). Removing the empty file and mentioning the other on a later visit: Designed (Stage 12). Whether it may delete it: **Open**.

## 8. Metadata exposure

| Service | Receives | Can observe | Never receives |
|---|---|---|---|
| Website host | Page requests | IP address, browser, time | The `#` part, files, names |
| Signaling server | Room ID, owner token, sealed messages | Both IP addresses, timing, message sizes, which two connected | The secret, file names, sizes, contents, local addresses |
| STUN (Cloudflare) | An address query | IP address, time | Anything about the transfer |
| The other person | Manifest and files | IP addresses, including the sender's local network address | Other files |
| Share channel | The whole link | Everything needed to receive until accepted | |
| TURN (not in first version) | Encrypted packets | Both IP addresses, volume, timing | Readable contents |

The signaling server logs no message bodies, room IDs or tokens, and holds IP addresses in memory only for rate limiting. No analytics anywhere. Hosting providers may keep their own logs; that is decided and disclosed in Stage 9.

## 9. Relay behaviour

No relay in the first version (D1): no TURN address is configured, so none can be used. When added: consent from both people each time, short-lived credentials, a visible "relayed" label, and DTLS stays end to end so the relay cannot read files.

## 10. Browser-specific risks

| Risk | Mitigation | Status |
|---|---|---|
| The site (or whoever controls its deployment) serves code that steals the secret or files | No third-party scripts, strict headers, reviewed and reproducible builds, public source before release. It cannot be removed for browser users; the desktop app avoids it | Accepted, disclosed |
| Script injection | CSP `default-src 'none'`; own scripts only, plus `'wasm-unsafe-eval'` for hashing; Trusted Types; `frame-ancestors 'none'`; `base-uri` and `form-action 'none'`; no HTML built from names | Designed |
| CSP gives no dependable limit on where WebRTC connects | Rely on preventing injection | Accepted |
| Browser extensions with page access | Cannot be prevented; say so | Accepted |
| History or sync keeps the link with its `#` part | `replaceState` on load. Whether Chrome's history then drops it | Open |
| Persisted folder permission or recipient key outlives the transfer | Delete on completion | Designed |
| Tab closed or crashed | Finished files kept, unfinished file restarts | Tested: reload, tab close and browser close discard partial data (step 9A). Resume designed |
| Chrome or Windows safety checks at `close()` may contact their vendor | Check and disclose | Open |

## 11. Desktop app risks

| Risk | Mitigation | Status |
|---|---|---|
| Interface code reaches the filesystem | No plugin or core permission granted to the page, no filesystem or shell plugin, the page names picked files by number and a path from it is refused | Built; the refusal has no test of its own |
| Secrets in logs | The agent writes no log; notifications hold no names or links; history holds no link, code, secret or path. A transfer under way also has a state file (secrets and file paths), protected with Windows DPAPI for this user with an extra fixed value, deleted when the transfer ends; tested that none of the link, key, file name or path is readable in it | Tested (Stage 12); DPAPI protects against other Windows users and other computers, not against malware running as the same user |
| Link kept by Windows clipboard history or cloud clipboard | Rust writes the clipboard with the exclusion flags | Open (confirm library support) |
| Local database read by another user | History is in the user profile, holds the picked names but no secrets, and can be cleared | Built. DPAPI: Designed, with resume |
| Tampered installer or update | Code signing and signed updates (Stage 15; signing costs money) | Open |

### Background agent (BACKGROUND_AGENT.md)

| Risk | Mitigation | Status |
|---|---|---|
| Another user or a remote computer controls the agent | Pipe permits only the signed-in session and refuses remote clients; no network port | Built; refusal of another account or a remote client untested |
| Another program takes the pipe name first | Agent refuses to start on a taken name; each side checks that the other is this same program | A second agent steps aside and a different program is let in nowhere (tested). A fake server was not tried |
| A program running as the same user gives the agent commands | Windows does not separate them, and such a program can already read the files. Narrow commands, every invitation visible | Accepted |
| Secrets now live as long as the agent | Today secrets exist only in memory | Built. DPAPI at rest: Designed, with resume |
| Agent runs unnoticed | Tray icon while running, "quit and stop", start at login off by default, ends itself when idle | Quit and idle exit tested. Tray and start at login untested |

### Stage 13: nearby and LAN-only (docs/DECISIONS.md, 2026-12-12)

| Risk | Mitigation | Status |
|---|---|---|
| Someone on the network reads the announcement (room and secret) and joins the room | Code comparison is mandatory on both sides: the sender approves, the receiver presses "It matches", and the agent refuses to save before that; the receiver also refuses an approval without a revealed code. A spoofed sender cannot make the real person's code match | Built; a sender that skips the code is refused (tested). Impersonation by a person who reads the code aloud to the wrong person is a social risk, as on the internet |
| Someone on the network occupies the room first (denial of service) | One recipient only; the sender can reject and the announcement stops once someone connects. Not prevented | Accepted |
| A device on the network takes the sender's place in the hub | `register` is accepted only from the program's own address, and the room must match the owner token's hash | Built; untested from a second device |
| Presence leak (who is on a network and that they are sending) | A sender announces only while a nearby send waits, with a generic name; a receiver announces nothing and looks only while its Receive screen is open | Built; announcement content checked in a test |
| A spoofed announcement points at a public address | Only private and link-local addresses are offered | Built; no test with a hostile announcement |
| Hub abuse (many connections, large or many messages) | 16 connections, 200 messages, 16 KiB, 10 s to say who you are | Built; limits untested under load |
| Desktop recipient trusts the sender's names | Same rules and shared vectors as the browser; frames, order, lengths, list size and path depth are checked; nothing is replaced in the chosen folder | Built; vectors and fault tests |
| A killed receiver leaves a placeholder and a `.passage-part` file in the chosen folder | None yet | Open (limitation) |
| Recipient key of a desktop receiver | Held in memory only; lost when the program stops, so such a transfer cannot be carried on | Built |

## 12. Dependency risks

| Dependency | Risk | Response |
|---|---|---|
| webrtc-rs 0.21.3 | Release candidate; one unexplained, self-recovering disconnect in the 10 GiB run | Pin exactly, one interface around it, WebView2 fallback, interop and tamper tests on every upgrade |
| WebView2, Chrome | Update on their own | Smoke test against current versions |
| hash-wasm | Single maintainer | Pin; test vectors shared with Rust |
| `chrono` (unmaintained notice) | Seen only in the Tauri experiment's lock file | Rechecked in Stage 6: in `Cargo.lock` but not compiled for Windows |
| All others | Vulnerable or hijacked releases | Lock files, `cargo audit` and `npm audit` in checks, few dependencies, no install scripts unless reviewed |

## 13. Other threats

| Threat | Response | Status |
|---|---|---|
| Someone else gets the link first | Sender approval before any file details; the intended recipient sees "already in use". No protection with approval off | "Already in use" tested (Stage 9). The list of files is sent only after approval (built, Stage 10) |
| A link holder poses as the sender, or sits in the middle | The server requires the owner token for the sender's place (tested). Against a link holder **and** a hostile server, only comparing codes helps | Designed; accepted when codes are not compared |
| Flooding the signaling server or the sender | Size and rate limits, at most 3 unaccepted connections, rooms exist only while the sender is connected | Server limits tested (Stage 9); the sender's limit of 3 is built, not tested; no load test |
| Hostile server denies or delays service | Cannot be prevented; no data is exposed | Accepted |
| A sender types someone else's name | Shown as a name they typed, not verified; the code comparison identifies the person | Designed |
| Malformed protocol messages | Strict parsing with size limits; fuzz tests (Stage 14) | Built; fuzzing Designed |
| Disk fills, drive removed | Stop cleanly, keep state, explain | Stop and explain: built, tested only with a simulated disk. Keeping state: Designed |

Stage 14 review: [SECURITY_REVIEW.md](SECURITY_REVIEW.md) (findings and checks) and [SECURITY_LIMITATIONS.md](SECURITY_LIMITATIONS.md) (what is not protected or not verified).
