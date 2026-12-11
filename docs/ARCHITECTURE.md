# Architecture

Stage 4, 2026-12-11. Status: **approved**. A design; section 8 says what exists in code. Security reasoning: [SECURITY_THREAT_MODEL.md](SECURITY_THREAT_MODEL.md). Measurements behind it: [../poc/README.md](../poc/README.md).

## 1. Components

```mermaid
flowchart LR
  subgraph S["Sender computer"]
    UI["App window<br/>React, in Tauri"] -->|"narrow commands"| CORE["Transfer engine<br/>Rust, webrtc-rs"]
    CORE --- DB[("SQLite state")]
    CORE --- SRC[("Chosen files")]
  end
  subgraph R["Recipient computer"]
    PAGE["Web page<br/>Chrome or Edge"] --> WORK["Worker<br/>receive, verify, write"]
    WORK --- DEST[("Chosen folder")]
  end
  HOST["Website host"] -.->|"page code"| PAGE
  CORE <-.->|"sealed setup messages"| SIG["Signaling server"]
  PAGE <-.->|"sealed setup messages"| SIG
  CORE -.-> STUN["STUN"]
  PAGE -.-> STUN
  CORE <==>|"files, encrypted, direct"| WORK
```

Solid thick line: file data. Dotted: everything else. No service in this picture ever carries or stores files.

| Component | Job | Technology |
|---|---|---|
| Desktop app | Choose files, invite, approve, send | Tauri 2, React, TypeScript |
| Transfer engine | Connections, reading, hashing, state | Rust, webrtc-rs 0.21.3, BLAKE3, SQLite |
| Web app | Website, receiving, basic sending (D2) | React, Vite, TypeScript, hash-wasm |
| Signaling server | Match two devices, pass sealed messages | WebSocket service (`ws` on Node); hosting not chosen yet |
| STUN | Public address discovery | Cloudflare's public server, disclosed |

## 2. Signaling flow

```mermaid
sequenceDiagram
  participant S as Sender
  participant G as Signaling
  participant R as Recipient
  S->>G: register with owner token
  Note over S,R: link shared outside the system
  R->>R: person presses Connect
  R->>G: join room ID
  R->>S: hello (sealed, relayed by signaling)
  S->>R: offer with certificate fingerprint
  R->>S: answer with certificate fingerprint
  S-->R: address candidates, both ways
  Note over S,R: direct encrypted channel opens, signaling no longer needed
```

The server keeps a room only while the sender is connected and stores nothing on disk. If the sender is offline the recipient is told exactly that. "Expired", "revoked" and "already in use" are sealed answers from the sender, so they are given only while the sender is still running; afterwards the recipient is told the sender isn't connected.

**Wire format (built, Stage 9).** One WebSocket at `/signal`, JSON text frames.

| Direction | Frames |
|---|---|
| To server | `register {owner}`, `join {room}`, `msg {data, to?}`, `drop {to}` |
| From server | `registered {room}`, `joined`, `msg {data, from?}`, `left {from}`, `error {code}` |

`data` is `[1][12-byte nonce][AES-256-GCM]`, base64url, with a separate HKDF key per direction and the room and direction as additional data. Inside: `hello`, `offer`, `answer`, `candidate`, `refused`. On the direct channel (`control`): `commit`, `random`, `reveal`, `approved`, `ping` every 3 s (lost after 10 s), `bye {reason}`. Exact shapes and limits: `packages/protocol/src/messages.ts`, mirrored in `crates/transfer-core/src/protocol.rs`.

Server limits: 16 KiB a frame; per address 60 connections, 30 rooms and 10 failed joins a minute; 3 unfinished recipients a room; 200 messages a connection. It writes no logs about rooms or visitors.

## 3. Data flow after connecting

```mermaid
sequenceDiagram
  participant S as Sender
  participant R as Recipient
  Note over S,R: new recipient compares codes, returning one proves its key
  Note over S: sender approves (default)
  R->>S: recipient key
  S->>R: manifest, in pages
  R->>S: accept
  loop each file, each 1 MiB block
    S->>R: data frames, then block hash
    R->>R: verify, write
    R->>S: acknowledged up to offset
  end
  S->>R: file fingerprint
  R->>R: compare, close file (finishing)
  R->>S: saved
```

## 4. Transfer protocol, version 1

Two reliable, ordered data channels, so that pause and cancel never queue behind file data.

**Control** (JSON): `auth` (proof or code exchange), `approved`, `recipient-key`, `manifest`, `accept`, `ack`, `retry-block`, `file-done`, `saved`, `pause`, `resume`, `cancel`, `error` (with a code), `ping`.

**Data** (binary): a 16-byte header (type, file index, offset) then payload. A message never exceeds the smaller side's maximum; webrtc-rs offers 64 KiB.

The manifest has a transfer ID and, per file, an index, path segments, size and modification time. Folders are sent as their files; no ZIP.

**Flow control** (tested in Stage 3): the sender keeps at most 8 MiB queued in the channel and 32 MiB unacknowledged.

## 5. States

`inviting → connecting → awaiting approval → reviewing → transferring ⇄ paused / reconnecting → finishing → saved`, with `failed`, `cancelled`, `expired`.

"Finishing" is required: `close()` took 13 s for 1 GiB in a real folder.

## 6. Recovery

| Event | What happens | Evidence |
|---|---|---|
| Network drops, page stays open | New connection, full handshake, continue from the last written block | Tested by killing the sender process; real network loss untested |
| Sender app restarts | State and secrets from the local database; same link and recipient | Designed |
| Recipient reloads or crashes | Finished files stay; the unfinished file restarts | Partial data discarded on a normal close (step 9A); resume designed |
| Computer sleeps | App asks Windows to stay awake during a transfer | Designed |

A connection counts as lost after 10 s without a ping reply. Recovery builds a new connection; ICE restart is not used.

Reading a leftover `.crswap` file to avoid restarting is a research idea, not part of this design.

**Stored on the recipient side** (IndexedDB): transfer ID, folder handle, recipient key, finished files and their fingerprints. Never file contents.
**Stored on the sender side** (SQLite): manifest, source paths, block hashes (about 10 MB per 300 GB), invitation state, protected secrets.

## 7. Connection types

Each side decides from its own `getStats()` and never from what the other claims: a relay candidate means **relayed** (later); both addresses private, link-local or `.local` means **local network**; any other connected pair is **direct**; otherwise **unavailable**. Two public IPv6 addresses therefore show as direct, not local.

## 8. Code layout

```
apps/web/            website and browser transfer
apps/desktop/        Tauri window and commands
packages/ui/         design tokens, font, shared components and the sending screens
crates/transfer-core/  Rust engine, behind one connection interface
packages/protocol/   message types and validation (TypeScript)
services/signaling/  the WebSocket server
test-vectors/        sealing and code cases both languages must pass (hashing and path cases later)
e2e/                 connection tests with real browsers
```

All exist since Stage 9. The Windows window does not call the Rust connection code yet (Stage 11).

## 9. Dependencies

Rust: `webrtc` (pinned), `tokio`, `ring`, `blake3`, `rusqlite`, `serde`, `tauri`. Web: React, Vite, TypeScript 6, hash-wasm. Exact versions are pinned in the package files and lock files (set in Stage 6); engine crates are added with the code that uses them. Added in Stage 9: see DECISIONS. Risks: section 12 of the threat model.

## 10. Still unproven

**Receiver worker:** the plan is to hand the data channels to the worker (compatibility data lists Chrome and Edge 130+), untested. Fallback: channels stay on the page and the worker only verifies and writes. Settled in Stage 10.

**What two-computer tests could still change:** number of channels or connections, message size, block and window sizes, and where receiving work runs. The security design does not depend on these.

Two computers on real networks; speed (7 to 18 MB/s measured on one machine, cause unknown); sizes above 10 GiB; STUN and NAT; high latency; local-network use without internet. (The sealed handshake is now tested, on one computer.) Nothing here shows 300 GB readiness.
