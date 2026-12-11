# Passage: product requirements

Status: **approved** (Stage 1, 2026-12-11). "Passage" is a working name.
Source: [MASTER_INSTRUCTION.md](MASTER_INSTRUCTION.md). Nothing described here is built yet.

## 1. Purpose

Move very large files and folders from one person's computer to another's without uploading their content to cloud storage.

Promise: **Your files are not uploaded to our cloud storage. They travel directly between devices whenever a direct connection is possible.**

## 2. Users

| User | Situation | Needs |
|---|---|---|
| Sender with large projects (video, photo, audio, design) | Has 10 to 300+ GB to hand to a client or colleague | Reliability, resume, knowing it arrived intact |
| Recipient | Was sent a link; may not be technical | No install, no account, clear accept step |
| Occasional sender | Has a few files and does not want to install anything | Send from the browser |

## 3. Use cases

| ID | Sender to receiver | Priority | In first release (MVP) |
|---|---|---|---|
| UC-0 | Windows app to desktop Chrome/Edge | P0 | Yes. Blocks release |
| UC-1 | Browser to browser | P1 | Basic version (see open decision D2) |
| UC-2 | Windows app to Windows app | P2 | No |
| UC-3 | Local network without internet | P3 | No |

## 4. Main journey (UC-0)

1. Sender installs the Windows app.
2. Selects files or folders and reviews names and sizes.
3. Creates a private invitation and shares the link through any messenger.
4. Recipient opens the link in Chrome or Edge.
5. The two devices connect.
6. Recipient reviews the file list and total size, then accepts or declines.
7. Recipient chooses a destination folder.
8. Files transfer, with measured progress.
9. Either side can pause and resume; interruptions recover.
10. Received files are verified and the result is shown to both.

The file list appears only after the devices connect (step 5), because the signaling service must never learn file names or sizes. The sender must therefore be online when the link is opened.

## 5. Functional requirements

### Selecting and inviting
- **FR-01** Select single files, multiple files and folders; drag and drop has a button alternative.
- **FR-02** Preserve folder structure. Never build a temporary ZIP.
- **FR-03** Show item names, sizes and total size before inviting.
- **FR-04** Create a unique, unguessable, short-lived invitation link; copy it in one action.
- **FR-05** Sender can see whether an invitation is active and revoke it.
- **FR-06** An expired or revoked invitation gives no access and says why. Expiry does not cut off a transfer already accepted.
- **FR-07** Sender approves a connecting recipient before any file details are sent; on by default, switchable per invitation (D5).

### Receiving
- **FR-10** Receive with no install, extension or account.
- **FR-11** Nothing is written to disk before the recipient accepts.
- **FR-12** Recipient chooses where files are saved.
- **FR-13** If the browser cannot write large files to disk, say so before accepting and offer an alternative. Never collect a large file in memory as a fallback.
- **FR-14** Reject unsafe paths and names (traversal, absolute paths, Windows reserved names); handle name collisions without silent overwrite.

### Transfer and recovery
- **FR-20** Stream in bounded chunks with backpressure. Versioned protocol with version negotiation.
- **FR-21** Pause, resume and cancel.
- **FR-22** Reconnect automatically after a network drop and continue from verified progress.
- **FR-23** Resume after the sender app restarts.
- **FR-24** Resume after the recipient reloads or reopens the browser, where the browser allows it (to be verified, Stage 3).
- **FR-25** Resume after a computer restart, where supported.
- **FR-26** Detect that a source file changed since the transfer started, and stop rather than mix versions.
- **FR-27** Verify chunks and finished files cryptographically; report corrupt or incomplete files. Never report data as saved before the filesystem guarantees it; ignore duplicate chunks and re-request missing ones.
- **FR-28** Handle low disk space, a removed drive and lost folder permission with a clear message and a way to continue.

### Status shown to users
- **FR-30** Total size, transferred, current speed, estimated time left, status and verification state. Estimates are labelled.
- **FR-31** Connection type in plain words: local network, direct, relayed, unavailable. Never by colour alone.
- **FR-32** A details view: encryption, which external services are involved, what they can observe, whether the sender is online.

### Connection
- **FR-40** Try a direct connection (local, then internet).
- **FR-41** A relay is never used without the user's explicit consent, and a relayed transfer is always labelled and stays encrypted end to end.
- **FR-42** If no connection is possible, explain why in plain words and what to try.

### Windows app
- **FR-50** Native file and folder selection; reads files without loading them whole.
- **FR-51** Keeps transferring in the background; notifies on completion or failure.
- **FR-52** Local transfer history and state that the user can clear.
- **FR-53** Closing or shutting down during a transfer warns first and keeps resumable state.

### Public website
- **FR-60** Landing page: navigation, hero with the interactive 40px grid (exactly as in Part 8 of the instruction), how it works, privacy, large-file capabilities, desktop app, footer.
- **FR-61** Pages for desktop download, privacy and connection details, and compatibility.

## 6. Non-functional requirements

Numbers marked * are proposed targets, to be confirmed by measurement in Stage 3.

- **NFR-01 Memory** does not grow with file size. Target*: under 500 MB added on each side during transfer.
- **NFR-02 Speed** is measured and reported, never simulated. Target set after Stage 3. Disk throughput and network use are measured too.
- **NFR-03 Privacy:** no accounts, no tracking, no third-party scripts or font requests. The signaling service never receives file contents, names or sizes, keeps only short-lived session data and logs no secrets.
- **NFR-04 Security:** established protocols and libraries only; the intended peer is authenticated; invitations resist guessing and replay; signaling is rate limited. Detail in Stage 4.
- **NFR-05 Desktop security:** least privilege, validated commands between interface and native code, no shell execution of untrusted input, signed releases, audited dependencies. Access only what the user selected; protect stored transfer metadata; never log file contents or secrets.
- **NFR-06 Web security:** strict Content Security Policy; document that the website supplies the code the recipient runs.
- **NFR-07 Accessibility:** keyboard use, visible focus, semantic markup, announced progress, sufficient contrast, reduced motion. Proposed standard: WCAG 2.2 AA.
- **NFR-08 Responsive** with no sideways scrolling at 320, 360, 390, 768, 1024, 1440px and wider, in portrait and landscape, with adequate touch targets and no hover-only controls.
- **NFR-09 Maintainability:** TypeScript strict mode, explicit Rust error handling, tests and linting, justified dependencies only.
- **NFR-10 Design:** the Crossing design (see [DECISIONS.md](DECISIONS.md)); light, original, no dashboard layouts.

## 7. Compatibility targets

| Environment | Intent |
|---|---|
| Windows 11 app | Supported sender. Windows 10 is not promised or tested (D7) |
| Chrome and Edge, desktop, current versions | Supported receiver, including large files |
| Firefox, Safari | Website works; large-file receiving not promised. Evaluate and state honestly |
| Mobile browsers | Website works fully; receiving only within what the device and browser can do (to be verified) |
| macOS and Linux apps | Not in MVP |

## 8. Screens

| Screen (brief 9.1) | Journey step |
|---|---|
| Landing page; desktop download page | Entry, 1 |
| File selection; file preparation | 2 |
| Create invitation; waiting for recipient | 3, 4 |
| Recipient invitation page; connection establishment | 4, 5 |
| Incoming transfer confirmation; destination selection | 6, 7 |
| Active, paused, reconnecting | 8, 9 |
| Verifying; completed; failed | 10 |
| Browser compatibility warning | 4 |
| Privacy and connection details | Any |

## 9. Not in the MVP

Local network discovery and offline mode; app-to-app transfer; nearby and trusted devices; macOS, Linux and mobile apps; sending from mobile; large-file receiving in Firefox and Safari; several recipients at once; accounts, subscriptions, cloud storage (the last three are not planned at all).

## 10. Known limitations and risks

- **Both computers must stay on and online** for the whole transfer.
- **Time depends on the slower connection**, often the sender's upload. 300 GB takes about 40 minutes at 1 Gbit/s, 6.7 hours at 100 Mbit/s and 33 hours at 20 Mbit/s (arithmetic, no overhead).
- **Some networks block direct connections.** Without a relay those transfers cannot happen.
- **A direct connection shows each side the other's IP address.** The product does not offer anonymity.
- **Browser writing to disk is the biggest risk.** The browser writes to a temporary file that replaces the real one only on close, so a reload or crash loses an unfinished file. Confirmed from the standard; see [TECH_RESEARCH.md](TECH_RESEARCH.md). Extra disk space should only be needed when overwriting (verify).
- **Native-to-browser WebRTC** in Rust is unproven for this project until Stage 3.
- **Large-file testing needs hardware** not currently available (about 54 GB free on the development PC).
- **An unsigned Windows installer shows a security warning**; signing costs money (Stage 15).

### Wording that needs care
- "Any file. Any size." can read as unlimited. Limits come from disk, network and time, and copy must say so.
- "Directly from you to them" is false for a relayed transfer.
- "Nothing in between" is inaccurate, since signaling exists. Direction D uses "Straight across."

## 11. MVP acceptance criteria

Test environment is recorded with every result: hardware, network, browser version, size.

| ID | Passes when |
|---|---|
| AC-01 | The 10-step journey completes between two separate computers on two different networks, over a direct connection |
| AC-02 | The recipient installs nothing and creates no account |
| AC-03 | Received files match the source byte for byte, with folder structure and names preserved |
| AC-04 | Memory stays within NFR-01 at 1 GB and at the largest size tested |
| AC-05 | After the network is cut mid-transfer, it continues without re-sending verified data |
| AC-06 | After the sender app restarts, and after the recipient reloads, the transfer resumes (or the limitation is documented and shown to users) |
| AC-07 | A corrupted chunk and a changed source file are both detected |
| AC-08 | Guessed, expired and revoked invitations are refused |
| AC-09 | Captured signaling traffic contains no file content, names or sizes |
| AC-10 | No relay is contacted without consent, and the shown connection type matches the real one |
| AC-11 | Unsafe paths in a hostile file list are rejected |
| AC-12 | Website passes NFR-07 and NFR-08 checks |
| AC-13 | The largest size claimed publicly has been transferred and verified. 300 GB is claimed only after a 300 GB test |
| AC-14 | A first-time user completes send and receive without help |

## 12. Success

The MVP succeeds when AC-01 to AC-14 pass. No usage analytics are planned, so success is judged by these tests and by direct user feedback.

## 13. Decisions (approved 2026-12-11)

| ID | Question | Decision |
|---|---|---|
| D1 | Relay in the MVP? | No. Direct only, with a clear explanation when it fails; an opt-in relay later |
| D2 | Browser sending in the MVP? | Yes, basic version, with no resume-after-reload promise |
| D3 | Invitation lifetime | 24 hours to be opened, revocable |
| D4 | Recipients per invitation | One |
| D5 | Sender approval of the recipient (Stage 4) | On by default, with a compared code; switchable per invitation |
| D6 | Unfinished accepted transfer | Lapses after 7 days without activity |
| D7 | Windows 10 | Not promised or tested |

**Roadmap overlap:** the brief builds browser-to-browser transfer in Stage 10 and lists browser sending again in Stage 13. Proposal: Stage 10 delivers the basic version, Stage 13 improves it.
