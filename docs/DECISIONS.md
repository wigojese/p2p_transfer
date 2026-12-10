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
