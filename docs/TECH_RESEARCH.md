# Technical research and recommendations

Stage 2, 2026-12-11. Status: **approved**. Nothing here has been built or benchmarked.

Evidence labels: **[P]** primary (standard, official docs, registry, project's own pages), **[S]** secondary (blogs, issue reports), **[V]** to verify in Stage 3.
Versions and licences come from crates.io, npm and GitHub on 2026-12-11. OSV.org listed no known advisories for the exact versions recommended below (older versions of Tauri, rusqlite and sha2 have had some).

## 1. The finding that shapes the design: saving to disk in the browser

- Writes through `createWritable()` go to a temporary file. The real file changes only when the stream is closed [P: spec, MDN, Chrome docs].
- `keepExistingData: true` copies the whole existing file into the temporary file first [P: spec].
- There is no in-place writing for ordinary folders. It exists only in the browser's private storage (OPFS), and Chrome has not implemented an in-place mode for `createWritable` [P: spec].
- Closing runs malware checks that can reject the file [P: MDN]. Duration for very large files is unknown [V].

What this means:

| Event | Result |
|---|---|
| Network drops, tab stays open | Fine. Keep the stream open and continue at the right offset. This covers "failed at 296 of 300 GB" |
| Tab reloads or crashes, or PC restarts | The unfinished file is lost. Files already closed are safe |

| Option | How | Cost |
|---|---|---|
| **A. Resume per finished file (recommended)** | Close each file when complete | One huge single file restarts after a reload or crash |
| B. Commit on an explicit Pause | Close, later reopen with a copy | One local copy of what is saved, and extra disk space meanwhile [V] |
| C. Split huge files into parts | Close each part | A second full rewrite to join them, or the user joins them |
| D. Stage in OPFS | Write in place, export later | System drive, quota, eviction. **Rejected** |
| E. Desktop receiver app | Native writes | Guaranteed resume, but recipient installs. Already planned as Stage 13 |

Committing periodically is not viable: saving a 300 GB file every 10 GB would copy about 4.35 TB locally.

"Verified" in the interface means the data's hash matched. "Saved" may only be shown after `close()` succeeds.

**To measure [V]:** `close()` time at 1 GB and 10 to 20 GB; what is left after a forced crash (is a `.crswap` file left?); whether the folder picker allows Downloads, Desktop and a drive root; which names Chrome refuses to create; extra space needed when overwriting.

### Browser support (MDN compatibility data 8.1.13) [P]

| | Chrome/Edge desktop | Chrome Android | Firefox | Safari / iOS |
|---|---|---|---|---|
| Folder and save pickers | 86+ | 132+ (behaviour [V]) | No | No |

So large-file receiving is Chrome and Edge only. Detect the feature, not the browser name. Chrome 122+ can remember folder permission if the user chooses it [P].

## 2. WebRTC on the desktop side

| Option | Version, licence | For | Against |
|---|---|---|---|
| **webrtc-rs `webrtc`** | 0.21.3 (2026-12-07), MIT/Apache | Pure Rust, TURN and gathering built in, mDNS in its core, transfer runs outside the window. Very active | Describes 0.21 as a 1.0 release candidate; no live-browser test in its CI; recent SCTP fixes [P] |
| **WebView2's own WebRTC** in Tauri | WebView2 158 installed | Same engine as the Chrome/Edge receiver, so interop risk is lowest | File bytes must cross from Rust into the page; Windows may throttle a minimised window [S]; keys handled in page code |
| libdatachannel + `datachannel` | 0.25.0 / 0.16.1, MPL-2.0 | Mature C++ core, states browser compatibility, TURN and mDNS | Thin Rust binding, CMake needed |
| str0m | 0.26.0, MIT/Apache | Clean sans-I/O design | No TURN client, gathering left to us, peer-to-peer less tested [P]. **Rejected** |
| iroh | 1.7.0 | Good native P2P | Not WebRTC, so it cannot reach a browser. **Rejected** |

**Recommendation:** do not choose on paper. Stage 3 builds the first two side by side; libdatachannel is the fallback.

Decided by: Chrome interop (including same-network connections); sustained speed and memory at 1 and 10 GB; behaviour when minimised; access to DTLS fingerprints (needed for authentication); TURN available for later.

Changing this after Stage 11 would be expensive, so the engine goes behind one interface.

## 3. Data channel behaviour

- Read `sctp.maxMessageSize` at runtime. Missing means 64 KiB [P: RFC 8841]. Start with 64 KiB messages and measure larger ones.
- Use `bufferedAmount` with `bufferedAmountLowThreshold`, plus a receiver-controlled window tied to disk speed.
- Speed on high-latency links may be limited by the SCTP window [V]. If so, test several parallel connections.
- webrtc-rs reports over 500 Mbit/s on its own benchmarks (maintainers' figure, not ours).

## 4. Other choices

| Area | Recommended | Alternative | Why, and the downside |
|---|---|---|---|
| Desktop framework | **Tauri 2.13** (not the 3.0 alpha) | Electron 45.7 | Small app, Rust backend, strict permissions. Needs the Rust and C++ toolchain; depends on WebView2 |
| Interface | **React 19.3, Vite 8.4, TypeScript 6.0.3** | Svelte; TypeScript 7.0 | Shared by web and app. TypeScript 7.0 lacks the API that lint tools need [S] |
| Signaling | **Small WebSocket service with a host-neutral protocol**; hosting picked in Stage 9 | Cloudflare Workers + Durable Objects; self-hosted `ws` or axum | Cloudflare: free tier (100,000 requests/day) but a third party sees IP addresses. Own server: monthly cost and upkeep |
| STUN | **Public STUN (Cloudflare), disclosed** | Google STUN; own coturn | Free and simple; the operator sees users' IP addresses |
| Relay (not in first version) | Decide later | Cloudflare TURN ($0.05/GB after 1,000 GB/month shared with its SFU [P]); coturn 4.19 on a VPS (BSD-style) | Managed is easy; own server gives control and a fixed bill |
| Integrity | **BLAKE3**: `blake3` 1.8.9 (Rust), `hash-wasm` 4.13 in a worker | SHA-256 via WebCrypto | WebCrypto hashes only a whole buffer at once. Per-chunk SHA-256 plus a hash of the list would also work with no dependency. Stage 3 checks speed and matching results |
| Desktop state | **SQLite via `rusqlite` 0.44** | `sqlx` 0.9 | Simple, synchronous, widely used |
| Browser state | **IndexedDB**: progress and folder handles only | none | Never file contents |
| Invitation security | **Long random secret in the link's `#` part**, used to authenticate both DTLS fingerprints | PAKE with a short code (`spake2` 0.4, last stable 2023) | The `#` part is not sent to servers, but page code can read it. Designed in Stage 4 |
| Local network | Direct ICE host candidates now; `mdns-sd` 0.22 for app-to-app later | none | Browsers cannot discover devices. A "Public" Windows network profile may block it |

Open [V]: whether Chrome's local-network permission prompt applies to WebRTC (secondary sources say not yet).

## Stage 3 follow-up
Checked (same machine only): both engines interoperate with Chrome; memory at 1 and 10 GiB (webrtc-rs); minimised WebView2 for about 80 s; Rust and browser BLAKE3 match. Altered fingerprints are rejected (Stage 4). Real folder (1 GiB): `close()` took 13 s; a forced close leaves a 0-byte target and a `.crswap` file. Still open: larger real-folder saves, refused names, overwriting, high latency, two computers, local-network prompt. See `poc/README.md`.

## 5. Sources

- Spec: https://fs.spec.whatwg.org/
- https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable
- https://developer.chrome.com/docs/capabilities/web-apis/file-system-access
- https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api
- https://developer.chrome.com/blog/local-network-access
- MDN compatibility data: https://github.com/mdn/browser-compat-data
- https://webrtc.rs/blog/2026/09/19/announcing-webrtc-v0.21.0.html
- https://github.com/webrtc-rs/rtc, https://github.com/webrtc-rs/webrtc
- https://github.com/algesten/str0m
- https://github.com/paullouisageneau/libdatachannel, https://github.com/lerouxrgd/datachannel-rs
- https://developers.cloudflare.com/realtime/sfu/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://github.com/coturn/coturn
- TypeScript 7 tooling [S]: https://blog.openreplay.com/upgrade-typescript-7/
- Registries: crates.io, registry.npmjs.org, api.osv.dev
