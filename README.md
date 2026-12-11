# Passage (working name)

Privacy-first peer-to-peer file transfer. **Early preview: files go from a browser or the Windows app to a browser, tested on one computer only. Nothing is hosted, and a dropped connection ends the transfer.** State: [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md).

## Needs
Windows 11, Node 24, and for the desktop app Rust (MSVC), the Visual Studio C++ tools and WebView2.

## Commands
| Command | Does |
|---|---|
| `npm ci` | Install |
| `npm run dev` | Website at http://localhost:5173 (`/preview` lists every sending and receiving screen) |
| `npm run dev:desktop` | Desktop app |
| `npm run check` | Format check, lint, type check, tests, web builds |
| `npm run check:rust` | Rust format check, clippy, tests |
| `npm run test:connect` | Two real browsers (installed Chrome and Edge) connect through the built site |
| `npm run test:transfer` | Files and folders between those browsers, compared byte for byte (`node e2e/transfer.mjs --large 1024` adds a large file) |
| `node e2e/folder.mjs` | Same into a real folder; a person has to choose it |
| `npm run test:native` | The Rust engine sends files to those browsers (needs Rust) |
| `npm run test:desktop` | The Windows app sends to a browser, with its window closed, killed and reopened |
| `npm run signal` | The signaling server on its own, port 8787 (`dev` and preview already include it) |
| `npm run build:desktop` | Debug desktop build, no installer. Links point at http://localhost:5173 unless `PASSAGE_SITE` is set when building |
| `npm run format` | Format the code (`cargo fmt --all` for Rust) |

## Layout
| Path | Holds |
|---|---|
| `apps/web` | Website and browser transfer |
| `apps/desktop` | The Windows app: its window and the background agent |
| `packages/ui` | Colours, font and shared components |
| `crates/transfer-core` | Rust engine: connecting, reading and sending |
| `packages/protocol` | Invitation, sealing, codes and message checks (TypeScript) |
| `services/signaling` | The server that introduces the two devices |
| `test-vectors` | Values both languages must reproduce |
| `e2e` | Connection and transfer tests with real browsers |
| `docs` | Requirements, design, architecture, security |
| `poc`, `design-samples` | Experiments and design prototypes, not product code |
