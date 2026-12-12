# Decisions

## 2026-12-11: Visual direction D (approved)
Chosen from four prototypes in `design-samples/directions.html` (A Manifest, B Handover, C Blocks, D Blue with red).

- Blue `#2340dd` leads: dropzone, buttons, icons, hero grid.
- Red `#d3102f` is a small accent only, meaning "moving right now", plus one square in the logo and the dropzone corner. Not for buttons or errors.
- Neutrals: page `#f3f4f2`, panel `#fff`, ink `#121419`, muted `#545963`, rule `#d6d9d5`.
- Schibsted Grotesk (OFL), self-hosted. No radius; squares follow the 40px grid.
- Transfer progress is a map of squares: blue verified, red arriving, grey remaining, with a text equivalent.
- Headline: "Straight across."

Rejected: a red-dominant version (too much red). Changing direction is cheap now and expensive after Stage 8.

## 2026-12-11: First-release scope (approved)
No relay at first; basic browser sending included; links wait 24 hours and can be revoked; one recipient per link. Details in PRODUCT_REQUIREMENTS section 13.

## 2026-12-11: Technology (proposed, awaiting approval)
Tauri 2, React + Vite + TypeScript 6, BLAKE3, SQLite (rusqlite) and IndexedDB, host-neutral WebSocket signaling, disclosed public STUN, secret-in-link authentication. Desktop WebRTC engine undecided until Stage 3 (webrtc-rs vs WebView2). Browser resume granularity: one finished file. Alternatives and reasons: TECH_RESEARCH.md.

## 2026-12-11: Repository
Remote `origin` is the private repository `wigojese/p2p_transfer` (connected at the user's request); `main` tracks it. Commits use the GitHub no-reply email (set for this repository). Ask before each commit or push. Project documents live in `docs/`.

## 2026-12-11: Resume in the browser
Approved with Stage 2: resume is per finished file. An unfinished file restarts if the recipient's tab closes or crashes; network drops with the tab open continue.

## 2026-12-11: Desktop WebRTC engine (approved with Stage 3)
webrtc-rs behind one interface, WebView2 as fallback. Evidence and risks: `poc/README.md`.

## 2026-12-11: Stage 4 (approved, including D5 to D7)
- Design: `ARCHITECTURE.md` and `SECURITY_THREAT_MODEL.md`.
- D5: the sender approves the recipient before any file details are sent, with a compared 6-digit code; on by default, switchable per invitation.
- D6: an accepted transfer lapses after 7 days without activity.
- D7: Windows 11 supported; Windows 10 not promised or tested.
- Receiver worker layout (and any minimum browser version) is settled in Stage 10.

## 2026-12-11: Stage 5 approved; design choice reopened
The user approved Stage 5 and asked, at the start of Stage 6, for three designs that differ in colour and in layout, shape, scrolling, movement between sections and flow. Direction D stays on record until one is chosen; its palette and square rules do not bind the samples. The scaffold waits for the choice, because tokens and components depend on it.

Samples (`design-samples/variants.html`): 1 Tiles (cobalt; squares, snapping screens, mosaic wipe, one step per screen), 2 Crossing (green and orange; circles, sideways route, both sides shown), 3 Folio (plum, butter, rose; folded sheets that stack, a growing record). Recommended: 3.

## 2026-12-11: Visual direction Crossing (chosen by the user)
Chosen over the recommended Folio. It replaces direction D. Accepted with it, as listed when the samples were delivered:
- Rounded shapes throughout, which Part 7.1 of the instruction lists under "avoid".
- Pine green leads instead of 7.1's restrained blue accent.
- **The hero grid lights in the lead green at 35%, not blue as Part 8.2 says.** Do not "fix" it back.

## 2026-12-11: Scaffold (Stage 6, approved)
- npm workspaces and one Cargo workspace. TypeScript 6.0.3, not 7: the lint tools do not support 7 yet.
- No router library: four path routes. Never hash routing, because the receive link keeps its secret after `#`.
- The built website carries the threat model's Content Security Policy as a meta tag. `frame-ancestors` needs a response header from the host (Stage 9).
- Hosting requirement for Stage 9: the host must answer every path (such as `/r`, the receive link) with `index.html`. `vite preview` does this; a plain static host would return 404.
- Desktop app: strict CSP, no global Tauri object, no plugin or core permissions, one command (`protocol_version`).
- Identifier `dev.passage.desktop` is a placeholder; settle it with the name before any release, because it decides where app data lives.

## 2026-12-11: Landing page (Stage 7, approved)
- Ported from `design-samples/v2-crossing.html` into `apps/web/src/landing/`.
- Grid trail: at most two cells are lit. When a third would be, the oldest is cleared at once instead of finishing its 900ms fade (Part 8.2: only the active and previous cell).
- Until Stage 8, choosing or dropping files shows the count and size and says nothing was sent. The page carries an "early preview" note; remove it only when sending and receiving work.
- A dropped folder is named but given no size, because its contents are not read yet.
- For Stage 8: the folder button uses a `webkitdirectory` input, and Chrome's own confirmation for it speaks of uploading (not seen in testing). Consider `showDirectoryPicker` in Chrome and Edge.
- No footer links to documentation or source code: there is no public page for either.
- In sideways mode the privacy picture and text sit side by side so the section fits short windows.

### Claims on the page that must be verified before publishing
Checked piece by piece; nothing uploaded to cloud storage; direct or not at all (no relay); encrypted; the server sees no file names or contents; each side sees the other's IP address; continues from the last checked piece after a drop; finished files kept if the receiving tab closes; the app sends in the background and continues after a restart; recipients install nothing; receiving large files in Chrome or Edge; Windows 11.

## 2026-12-11: Sending and receiving screens (Stage 8, approved)
- Sending screens live in `packages/ui/src/flow/` (website and Windows app share them); receiving screens in `apps/web/src/receive/`.
- Each journey is one reducer. The engine will send the same events the sample controls send now.
- **Real:** choosing and dropping files and folders (dropped folders are now listed all the way down), the file list and totals, copying, the browser capability check, the pasted link shape check.
- **Sample:** the link, connection, code, progress, completion and errors. From the link screen on, a "Sample screens" notice shows and the files are invented, never the person's own. Progress never moves by itself.
- Sample controls are a separate dashed box. Remove them, the sample data and the notice when the engine is connected; do not publish the site before that.
- The folder button keeps the `webkitdirectory` input: it works in more browsers than `showDirectoryPicker`. Chrome's "upload" wording has still not been seen in testing.
- Receiving screens say a folder's name only: the browser does not reveal its full path (the Stage 5 prototype showed one).
- A browser without `showDirectoryPicker` is told to use Chrome or Edge before anything connects.
- Privacy, Windows app and a new compatibility page are written; each says transfers do not work yet.
- Desktop window: `dragDropEnabled` is off so files can be dropped on the page. Native file selection is Stage 11 and may change this.
- Not built yet: leaving-the-page warning, closing-the-app interception (the question exists, reached by a sample control), Windows notification, history, "local network" label. Empty folders are not kept in the list.
- Keyboard focus: a new step moves it to the heading; if the focused button disappears it goes to the heading, or to the next row after "Remove".
- A touch-only device without the folder picker is told to open the link on a computer, not to change browser.

### Claims added by Stage 8, to verify before publishing
Link stops working after 24 hours unaccepted and 7 days idle; revoke works at once; one recipient; name collisions saved as "(2)"; no file details before approval; STUN by Cloudflare; the app reads only picked files; planned code signing.

## 2026-12-11: Signaling and connection (Stage 9, approved)
- The website and the Windows app's engine each implement protocol v1; `test-vectors/` (made with a third implementation, `make.mjs`) keeps them the same.
- Signaling is served at `/signal` on the website's own origin by default; `VITE_SIGNALING_URL` names another server and is added to the CSP.
- The server logs nothing about rooms, visitors or addresses. Rate limits keep addresses in memory for one minute.
- STUN only (`stun.cloudflare.com`). No TURN code, address or setting exists, so no connection can be relayed.
- The recipient's secret moves from the address bar to `sessionStorage` and is removed once the invitation is spent.
- "Local network" is decided from addresses. Chrome hides its own, so they are read from the session description.
- Connected screens say plainly that nothing is sent; no file name or size leaves the sender.
- Deferred to Stage 12: the recipient key and returning-recipient proof, and 7-day idle expiry. Deferred: the sender's typed name (with the manifest), route label and wiring for the Windows app (Stage 11).
- The native sender listens on one network interface (the default route). A computer with a VPN or several networks may need all of them.
- webrtc-rs drops queued data when a channel is closed, so the native sender waits 500 ms after a goodbye.
- **Open, the user's choice: where the signaling server and website are hosted.** Nothing is deployed. The host must serve `index.html` for every path, HTTPS and WSS, and send `frame-ancestors 'none'`; set `TRUST_PROXY=1` only behind a proxy that sets the client address.

### New dependencies
| Name | Why |
|---|---|
| `ws` 8.23.2 | WebSocket server; no dependencies of its own |
| `@types/ws`, `playwright-core` 1.66.0 (development) | Types; drives the installed Chrome and Edge, downloads no browser |
| `webrtc` =0.21.3 | The engine chosen in Stage 3 |
| `ring` | HKDF, AES-GCM, SHA-256, random |
| `tokio`, `tokio-tungstenite` (`native-tls`) | Async runtime; WebSocket client using Windows' own TLS (`wss` not yet tested) |
| `futures-util`, `async-trait`, `base64`, `serde`, `serde_json` | Small helpers the above need |

## 2026-12-11: Research step 9A before Stage 10 (approved)
Experiments and documents only, for the requirement in BACKGROUND_AGENT.md: browser resume after closing the tab, Syncthing comparison, agent and local IPC design, Windows background behaviour. Hosting is still open.

## 2026-12-11: Large unfinished files in the browser
The user chose to offer both: per-file resume (A) and pieces (B), picked by the recipient. This extends the Stage 2 decision. Details in BACKGROUND_AGENT.md, approved with step 9A, together with the agent design and keeping our own engine instead of Syncthing.

## 2026-12-11: Transfer engine (Stage 10, approved)
- Browser to browser. Protocol in ARCHITECTURE section 4.
- No receiver worker and no minimum browser beyond having the folder picker (tested: Chrome and Edge 158). Hashing with `hash-wasm` 4.13.0 on the page; the CSP gained `'wasm-unsafe-eval'` for it.
- A connection drop ends the transfer. Reconnecting needs the sender to recognise the same recipient (the recipient key, Stage 12).
- "Continue later" in pieces is written (`writeInPieces`) but not offered: without Stage 12 there is nothing to continue.
- A name the browser refuses to create is skipped and listed. In a real folder Chrome 158 refused `.lnk`, `.url`, `desktop.ini` and a `~$` Office lock file name, and accepted `.exe` and `.local`.
- A source file that changed before it was read is skipped and both sides are told. The sample screen offering to send the new version is not built.

## 2026-12-11: Windows app (Stage 11)
- One program in three modes (window, agent, launcher), as designed in step 9A. Tray and notifications belong to the agent.
- History and settings are two JSON files, not SQLite: nothing yet needs more, and no secret or path is stored. Revisit with resume.
- Because no secret or path is stored, a transfer cannot continue after the agent or computer restarts. It is listed as interrupted. Resume and the recipient key are Stage 12.
- Drops are handled in Rust (`dragDropEnabled` is on again), so the page never sees a path.
- Hidden system files inside a folder (such as `desktop.ini`, `Thumbs.db`) and links are not sent; the count is shown. A file picked by itself is always sent.
- With no window, nothing active and start at sign-in off, the agent ends after 30 s.
- Defaults: keep sending when the window closes: on. Start at sign-in and stay awake: off.
- The website address is fixed when the app is built (`PASSAGE_SITE`, otherwise http://localhost:5173). Test-only settings are read only by debug builds.

### New dependencies
| Name | Why |
|---|---|
| `blake3`, `bytes` | Block hashes and frames in the engine |
| Tauri `tray-icon` feature, `tauri-plugin-dialog` | Tray, Windows file dialog |
| `notify-rust` (already inside Tauri's notification plugin) | Windows notifications. Used directly after the plugin showed nothing in the first Stage 12 test: it ran the call on a background task and dropped the error. Shown from a thread of its own; confirmed visible in the debug build (2026-12-11) |
| `windows-sys` | Pipe permissions, process check, keep-awake, start-at-sign-in entry |
| `serde`, `serde_json`, `tokio` (desktop) | The pipe messages and the agent |

### Stage 12: returning recipient
- Only a native sender can be returned to. The page retries only after the sender answered its `key` with `kept`; the browser sender does not, so a lost connection there ends the transfer as before (it would otherwise wait for ever for a page that cannot answer).
- `later` (page closing but able to return) is not `bye` (final). Only a page that keeps its place says `later`; the sender then waits as for a drop, and gives up after 7 days.
- "Keep my place" is the recipient's choice (step 9A option B): pieces of 64 MiB, about twice the space for the file in progress, default on from 256 MiB. Without it a reload still loses that file.
- A sender that is stopped on purpose (Quit, Cancel) tells the recipient and deletes its state. One that is killed or signed out of resumes at the next start, only once the transfer was approved.
- Secrets and file paths of a transfer under way are kept in a DPAPI-protected file per transfer, not in the history file and not in a database.
- A returning page proves it holds the key with HMAC over both certificate fingerprints, so a connection replaces another only after both sides pass; someone with only the link cannot take over.
- On return the sender re-hashes the earlier blocks of the file it was in. This costs read time but also notices a source file that changed.
- Network faults for tests are switches inside the apps, read only by debug builds (`PASSAGE_TEST_FAULT` in the app, `PASSAGE_FAULT` in the example sender): no firewall rules or outside tools.

## 2026-12-12: Additional transfer modes (Stage 13)

Scope chosen by the user: desktop to desktop, LAN-only mode, nearby discovery. Browser to browser already existed (Stage 10). Trusted devices were not chosen and are not built.

- **Desktop receives.** `transfer-core` gained a receiving engine (`receiver.rs`, `store.rs`, `paths.rs`) that mirrors the browser's `recipient.ts`, `receive-files.ts` and `paths.ts`. The sender is untrusted: frame order, lengths, the list of files and every name are checked, and the Rust name planner passes the same shared vectors as the browser's (`test-vectors/transfer-v1.json`, six cases added: normalisation, dots and spaces, an emoji at the length limit, reserved names, case folding of folders, long extensions).
- **Writing.** A file is written under a temporary name (`.passage-part`) beside a placeholder, and moved into place only after its fingerprint passes. A name that is taken, including one already in the folder, gets a number; nothing is ever replaced. A file that cannot be created because Windows refuses its name or path length is left out (as in the browser).
- **Reconnect** works as in the browser (key, proof, `rejoin`, 0.5 s doubling to 30 s) **while the program runs**. If the program stops, the transfer cannot be carried on and the partial file is removed. If it is killed rather than stopped, a placeholder and a `.passage-part` file stay in the chosen folder (listed as a limitation). The sender then waits as for any returning recipient.
- **Disk full, folder trouble and a file arriving damaged three times** end the native transfer with a stated reason. The browser offers retry or skip; the native receiver does not yet.
- **A goodbye after `done` is not a departure.** The sender now remembers that the recipient said it saved everything, and reports Saved when the goodbye overtakes its own transfer task (found by the native-to-native test; the browser recipient hid it by timing).
- **LAN-only mode is desktop to desktop only.** A browser page served from the internet cannot open `ws://` to a LAN address, and one served from `http://` on the LAN has no `crypto.subtle` or folder picker. So no web page takes part.
- **No server.** The sending program runs a small signaling hub (`lan.rs`, the same job and messages as `services/signaling`) on one local address, never on all of them. Only a connection from the program's own address may take the sender's place, so another device on the network cannot register or take over; up to three recipients, 200 messages and 16 connections, no logging, nothing stored. No STUN is used, so the connection is made from local addresses only.
- **Nearby discovery** uses mDNS (`_passage._tcp`). The **sender** announces, only while a nearby send is waiting for someone, and stops when someone connects. The **receiver** looks only while its Receive screen is open. So nothing is announced by a device that is only receiving, and nothing at all when nobody is sending. The announcement holds the room and secret from the link and a name: the generic "A device on this network" (nothing the person typed).
- **Code comparison is mandatory in LAN mode.** Anyone on the network can read the announcement and so join the room; what keeps the wrong device out is the code both people compare and the sender's approval. The sender forces "ask first" for nearby sends, and the receiver refuses an approval that came without a revealed code (`require_code`; tested with a sender that skips it).
- **The receiver confirms the code too.** A link authenticates the sender because only they have it; a nearby announcement does not, and every one shows the same generic name. So on a nearby receive the person must press "It matches" before anything is offered or saved, and the agent refuses to save until they have (the sender's approval alone shows nothing). Two senders waiting at once cannot be told apart in the list; the code is what tells the real one.
- **Address choice.** The address that would reach the internet is used when it is private (other devices can reach it); offline, the first private address of an interface that is not a loopback. A machine with several adapters (VPN, WSL, Hyper-V) may still pick the wrong one offline; not tested.
- **Looking for devices stops when the last window closes**, not only when the Receive screen is left.
- **A nearby send cannot be carried on after a restart** (the hub's address changes), so no state file is written for it and it is shown as stopped.
- **Hidden and system files** (decided now): a file that is both hidden and a system file (desktop.ini, Thumbs.db) is not sent, and the count is shown before the link is made; an ordinary hidden file is sent. A browser sender cannot see these attributes, so it sends everything it is given.
- **Windows Firewall.** The first time a program listens, Windows may ask whether to allow it on private networks. No firewall rule is created or changed by Passage. Not tested across two computers.

### New dependencies (Stage 13)
- `mdns-sd` (mDNS announce and browse, pure Rust), `if-addrs` (to find a private network address when offline), `unicode-normalization` (NFC for received names, as the browser does). All three are widely used; mDNS can be flaky on Windows because several programs share UDP port 5353, so discovery is tested on one computer only and reported that way.
- The `tokio` `net` feature is now enabled for the hub.
