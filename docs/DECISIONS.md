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
