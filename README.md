# Passage (working name)

Privacy-first peer-to-peer file transfer. **Early scaffold: nothing can be sent yet.** State: [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md).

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
| `npm run build:desktop` | Debug desktop build, no installer |
| `npm run format` | Format the code (`cargo fmt --all` for Rust) |

## Layout
| Path | Holds |
|---|---|
| `apps/web` | Website and, later, browser transfer |
| `apps/desktop` | Tauri window and commands |
| `packages/ui` | Colours, font and shared components |
| `crates/transfer-core` | Rust transfer engine |
| `docs` | Requirements, design, architecture, security |
| `poc`, `design-samples` | Experiments and design prototypes, not product code |
