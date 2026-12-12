# Architecture

Stage 4, 2026-12-11. Status: **approved**. A design; section 8 says what exists in code. Security reasoning: [SECURITY_THREAT_MODEL.md](SECURITY_THREAT_MODEL.md). Measurements behind it: [../poc/README.md](../poc/README.md).

## 1. Components

```mermaid
flowchart LR
  subgraph S["Sender computer"]
    UI["App window<br/>React, in Tauri"] -->|"narrow commands, local pipe"| CORE["Passage Agent<br/>Rust, webrtc-rs"]
    CORE --- DB[("History and settings")]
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
| App window | Choose files, invite, approve, watch | Tauri 2, React, TypeScript |
| Passage Agent | Owns transfers, history, tray and notifications; outlives the window | The same program, started with `--agent` |
| Transfer engine | Connections, reading, hashing, sending; runs inside the agent | Rust, webrtc-rs 0.21.3, BLAKE3 |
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
  Note over S,R: recipient key (Stage 12, not built)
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

Built in the browser (Stage 10) and in Rust (Stage 11). Two reliable, ordered data channels, `control` and `data`.

**Control** (JSON): the connecting messages of section 2, then `manifest` (pages of at most 60,000 characters: transfer ID, sender's typed name, file count, and per file the path segments, size and modification time), `accept`, `ack {at, epoch}`, `from {file, offset, epoch}`, `saved {file}`, `done {saved}`, `pause`, `resume`, `cancel`. After approval (Stage 12): `key {k}` (recipient to sender, once; 32 random bytes), `kept` (sender: it holds the key, so the page may come back), `challenge {n}` (sender, on every new connection once it holds a key), `proof {r, mac}`, `verified {mac}`, `rejoin {id, file, offset, epoch}` (where the returning recipient carries on; named `rejoin` because `resume` already means un-pause). `mac` is HMAC-SHA256 over a role label, both DTLS fingerprints and both random values; vectors are in `test-vectors/signaling-v1.json`.

**Data** (binary): a 16-byte header `[type][epoch][0][0][file: u32][offset: u64]`, big-endian, then the payload, at most 64 KiB a message. Types: 1 data, 2 block hash (after each 1 MiB block), 3 file end with its fingerprint, 4 file can no longer be read. File fingerprint: BLAKE3 of `passage/1 file`, the size and the block hashes. Cases in `test-vectors/transfer-v1.json`.

The recipient acknowledges after writing, not on arrival. `from` asks for data again from a block; the epoch lets frames already on the way be ignored. A bad block is asked for three times, then the person decides. Folders are sent as their files; no ZIP.

**Limits:** the sender keeps at most 8 MiB queued in the channel, 32 MiB unacknowledged and 64 files not yet reported saved. At most 100,000 files, 32 folders deep.

A control message can still wait seconds behind queued file data, so a connection is closed only once its channel reports a clean close (or after 15 s).

## 5. States

`inviting → connecting → awaiting approval → reviewing → transferring ⇄ paused / reconnecting → finishing → saved`, with `failed`, `cancelled`, `expired`.

"Finishing" is required: `close()` took 13 s for 1 GiB in a real folder.

### Stage 13: modes

| Mode | Sender | Receiver | Server | Status |
|---|---|---|---|---|
| Browser to browser | page | page | signaling (internet) | Stage 10 |
| Windows app to browser | app | page | signaling | Stage 11 |
| Browser to Windows app | page | app (`receiver.rs`) | signaling | Stage 13, tested on one computer |
| Windows app to Windows app | app | app | signaling | Stage 13, tested on one computer |
| Nearby, LAN only | app with a hub on a local address, announced by mDNS | app, found in its Receive screen | none | Stage 13, one computer |

The receiving engine is the sender engine's counterpart: one task owns the state, the files are written by a thread of its own (`store.rs`), and the hub (`lan.rs`) is the same job as `services/signaling`. After approval the receiver gives the sender a key, kept in memory.

## 6. Recovery

| Event | What happens | Evidence |
|---|---|---|
| Network drops, page stays open | The page connects again by itself (0.5 s, doubling to 30 s), both sides prove they hold the key, and the sender carries on from the last block the page wrote, re-hashing the earlier blocks of that file. A sender that never answered `kept` (the browser sender) cannot be returned to: there the transfer ends as before | Built (Stage 12, native sender to browser). Tried with two cut connections in one 200 MiB file, bytes identical |
| Sender program stops without being asked (crash, kill, sign-out) | At the next start the agent reads the protected state file, registers the same room again, and waits for the recipient, who returns as after a drop. A deliberate Quit or Cancel tells the recipient and deletes the state | Built (Stage 12). Tried: agent killed mid-file, started again, page carried on, bytes identical. Only after approval: a link nobody has used yet is not kept |
| Recipient reloads or closes the tab | With "Keep my place" on (default for files of 256 MiB and up): the page said `later`, the sender waits (up to 7 days), the page reopened from the same link finds its record, asks for the folder again, and carries on from the last finished 64 MiB piece. With it off: finished files stay, the unfinished file restarts, and the sender is told with `bye` | Built (Stage 12). Tried: reload and closed tab, 200 MiB, bytes identical, no pieces left behind |
| Computer sleeps | App asks Windows to stay awake during a transfer | Designed |

A connection counts as lost after 10 s without a ping reply. Recovery builds a new connection; ICE restart is not used.

Reading a leftover `.crswap` file to avoid restarting is a research idea, not part of this design.

**Stored on the recipient side** (IndexedDB `passage-kept`, only with "Keep my place"): the list of files, folder handle, recipient key (a non-extractable CryptoKey), the file in progress with its finished pieces, files saved and skipped. Never file contents; those are in the folder as `name.part-N` until the file is joined. Deleted when the transfer ends or is stopped. Pieces are 64 MiB; a file needs about twice its size while it is joined.
**Stored on the sender side, today** (`history.json`, `settings.json` in `%LOCALAPPDATA%\Passage`): the picked names, sizes, status and progress of at most 200 transfers. No link, code, secret or path. An unfinished transfer is marked "interrupted" when the agent next starts.
**Needed for resume (Stage 12):** manifest, source paths, block hashes (about 10 MB per 300 GB), invitation state and protected secrets, probably in SQLite.

## 7. Connection types

Each side decides from its own `getStats()` and never from what the other claims: a relay candidate means **relayed** (later); both addresses private, link-local or `.local` means **local network**; any other connected pair is **direct**; otherwise **unavailable**. Two public IPv6 addresses therefore show as direct, not local. The Rust side reads the selected candidate pair instead of statistics.

## 8. Code layout

```
apps/web/            website and browser transfer
apps/desktop/        the Windows app: window (React) and agent (Rust)
packages/ui/         design tokens, font, shared components and the sending screens
crates/transfer-core/  Rust engine, behind one connection interface
packages/protocol/   message types and validation (TypeScript)
services/signaling/  the WebSocket server
test-vectors/        sealing, code, fingerprint and path cases both languages must pass
e2e/                 connection and transfer tests with real browsers
```

All exist since Stage 9.

**The Windows app (Stage 11).** One program, three modes: the window (no argument), `--agent` (no window; tray and notifications) and `--launch-agent`, which starts the agent and exits so that ending the window's process tree leaves the agent running. They talk over a named pipe limited to the signed-in session, remote clients refused, and each side checks that the other end is this same program. Messages are a 4-byte length and JSON, at most 8 MiB. The page names picked files by number; paths stay in Rust. With no window, nothing active and start at sign-in off, the agent ends after 30 s.

## 9. Dependencies

Rust: `webrtc` (pinned), `tokio`, `ring`, `blake3`, `serde`, `tauri`; `rusqlite` when resume needs it. Web: React, Vite, TypeScript 6, hash-wasm. Exact versions are pinned in the package files and lock files (set in Stage 6); engine crates are added with the code that uses them. Added in Stages 9 and 11: see DECISIONS. Risks: section 12 of the threat model.

## 10. Still unproven

**No worker:** receiving, hashing and writing run on the page. During a 1 GiB transfer the longest main-thread task was 105 ms, far below the 10 s after which a connection counts as lost. A worker stays an option if larger transfers or slower computers show otherwise.

**What two-computer tests could still change:** number of channels or connections, message size, block and window sizes, and where receiving work runs. The security design does not depend on these.

Two computers on real networks; speed (7 to 18 MB/s measured on one machine, cause unknown); sizes above 10 GiB; STUN and NAT; high latency; local-network use without internet. (The sealed handshake is now tested, on one computer.) Nothing here shows 300 GB readiness.
