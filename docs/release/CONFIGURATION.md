# Configuration and environment variables

Stage 15 draft, 2026-12-12. Nothing here has been deployed. Every setting below was read from the code; the server settings were exercised by `e2e/release.mjs` on this computer (plain HTTP, no proxy).

## 1. The production server (`deploy/server.mjs`)

One Node process (Node 24 or newer) that serves the built website and the signaling service on one port. It keeps nothing on disk and logs nothing about requests.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | Port to listen on. |
| `HOST` | `127.0.0.1` | Address to listen on. Keep the default behind a proxy; use `0.0.0.0` only inside a container. |
| `SITE_DIR` | `apps/web/dist` | The built website. Build it first with `npm run build -w @passage/web`. The server refuses to start if the built page has no security policy. |
| `ORIGINS` | none | Comma-separated extra website origins allowed to open the signaling connection (for example a second domain). The site's own host is always allowed. Programs that are not browsers send no origin and are admitted. |
| `TRUST_PROXY` | off | Set to `1` only behind a proxy that sets `X-Forwarded-For` and `X-Forwarded-Proto` itself. It makes the per-address limits use the last forwarded address and turns on the HSTS header when the proxy says the request was HTTPS. **If set without such a proxy, anyone can fake their address and skip the limits.** |

Fixed in code (change the code, not a variable): signaling limits in `services/signaling/src/limits.ts` and `rooms.ts` (30 open and 60 new connections a minute and 10 failed joins a minute per address; 5,000 rooms; 3 recipients per room; 200 messages and 16 KiB per message), a sender's room lasts at most 8 days, a recipient connection 15 minutes, an idle new connection 10 seconds.

`/health` answers `ok` and nothing else.

The older standalone signaling server (`npm run signal`, `services/signaling/src/main.ts`) takes `PORT`, `ORIGINS` and `TRUST_PROXY` too, but serves no website. Use `deploy/server.mjs` for production.

## 2. Building the website

| Variable (at build time) | Default | Meaning |
|---|---|---|
| `VITE_SIGNALING_URL` | the page's own host, `/signal` | Full `wss://` address of a signaling server on **another** host. Leave unset when `deploy/server.mjs` serves both. If set, its origin is added to the page's `connect-src`, so the build must be redone to change it. |

The security policy is written into the page at build time (`apps/web/vite.config.ts`). `deploy/server.mjs` repeats it as a header and adds `frame-ancestors 'none'`.

## 3. Fixed outside addresses

| Address | Used for | Where |
|---|---|---|
| `stun:stun.cloudflare.com:3478` | Learning a device's public address (browser) | `apps/web/src/net/peer.ts` |
| Same helper (native) | Same, in the Windows app | `STUN` in `crates/transfer-core` |

Both leak the device's address to that helper. LAN-only mode asks no helper. Changing the helper means changing the code; a setting is not offered. Passage runs no relay (TURN) server: a connection that cannot be made directly fails with a clear message.

## 4. The Windows app

No environment variables are read in a release build. The test settings (`PASSAGE_DATA`, `PASSAGE_SITE`, `PASSAGE_TEST_*`) are read only in debug builds (`test_setting` returns nothing otherwise; `tests/rules.rs` keeps other reads out of the code). A full release build has not been made or run yet.

| Setting | Where | Notes |
|---|---|---|
| Website address for links the app creates | `PASSAGE_SITE` **at build time** (for example `PASSAGE_SITE=https://example.org`) | A release build fails to compile without it (verified: `cargo check --release` fails with the message, and passes with it set). A debug build uses `http://localhost:5173`. |
| Keep sending when the window closes | In the app | Default on |
| Start at sign-in, stay awake | In the app | Default off |
| Where data lives | `%LOCALAPPDATA%` (history, settings, state files of unfinished transfers) | Per Windows user. Removing the app does not remove it; see the user guide. |
| App name, identifier, version | `apps/desktop/src-tauri/tauri.conf.json` | `Passage`, `dev.passage.desktop`, `0.0.0`. All three are placeholders (see the checklist). |

## 5. Secrets

The product has no API keys, accounts, databases or server-side secrets. What needs protecting at release time is the **signing key** for the installer and updates (see INSTALLER_SIGNING_UPDATES.md), which must never be stored in the repository.
