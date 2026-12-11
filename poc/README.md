# Stage 3: proofs of concept

Throwaway experiments, not product code. Raw numbers: `results.jsonl`.

## Conditions
All runs on one laptop (i7-7700HQ, 16 GB, Windows 11), sender and receiver on the **same machine**, headless Chrome 158. Received files went to the browser's **private storage (OPFS) on a hard disk (D:)**, not to a user-chosen folder. Test data is generated from a fixed pattern. Each case was run **once**, so small speed differences mean nothing.

## Results
Every completed transfer matched byte for byte when read back after saving.

| Test | Sender | Size | MB/s | Peak memory sender / receiver (MiB) |
|---|---|---|---|---|
| A. Browser to browser | Chrome | 1 GiB | 12.1 | 435 / 511 |
| A. From a real file | Chrome | 512 MiB | 11.7 | 499 / 487 |
| B. Native | webrtc-rs 0.21.3 | 1 GiB | 14.3 | 103 / 483 |
| B. Native | webrtc-rs 0.21.3 | 10 GiB | 17.7 | 107 / 607 |
| B. WebView2 in Tauri 2 | WebView2 | 1 GiB | 11.5 | 265 / 540 |
| B. Same, window minimised | WebView2 | 1 GiB | 13.0 | 278 / 511 |

Memory is private bytes summed over all processes of each side, sampled about once a second, browser baseline included.

- **C. Writing as data arrives:** works with `createWritable()`. At 10 GiB receiver memory peaked at 607 MiB. `close()` took 4 ms in OPFS; **this says nothing about a real folder**, where Chrome runs safety checks.
- **D. Backpressure:** with writes slowed to about 5 MB/s, data waiting to be written peaked at 32 MiB with the receiver window on and 178 MiB (still growing with file size) with it off. Keep the window.
- **E. Interruption:** the sender process was killed at 40% and restarted. The receiver noticed after 5.2 to 5.5 s (its own 5 s no-data timer), was connected again 1.8 to 2.4 s later (including the runner's deliberate 1 s pause and process start, so this is not a network figure) and resumed at the exact offset with the file still open. All three senders passed.
- **Hashing:** BLAKE3 from Rust and from `hash-wasm` matched. Reading back and checking 10 GiB took 127 s (about 85 MB/s, disk and checks included).
- **DTLS fingerprint:** the lines are present in the session descriptions the native side holds.

## Real folder (visible Chrome, folder chosen by the user on D:, a hard disk)
- **Save:** 1 GiB from the native sender arrived intact at 14.9 MB/s. After the last byte, `close()` took **13.0 s** (4 ms in OPFS). The cause is probably Chrome's safety checks (not confirmed), and one size cannot show how it grows. The interface needs a "finishing" state, and "saved" must wait for it.
- **Forced browser close at about 50%:** the folder held `passage-test-1000MiB.bin` at **0 bytes** and `passage-test-1000MiB.bin.crswap` at 533 MB, roughly everything received. Nothing cleaned them up while we looked.
- **Open idea, untested:** the page might read the `.crswap` file back through the folder permission and resume from it, at the cost of a local copy. It relies on undocumented behaviour; Chrome may not allow or keep it.

## Certificate fingerprint (added in Stage 4)
`--tamper answer`, `--tamper offer` and `--tamper remove` each ended with the connection `failed`, no channel opened and 0 bytes. Untouched runs before and after passed. Native sender and headless Chrome only.

## Speed
7 to 18 MB/s is **slow for one machine**, and the cause is unknown. Chrome's data channel used about three CPU cores on this 2017 processor. A bare in-page test (both ends in one page, so they compete) gave 6 to 8 MB/s in Chrome and Edge. Receiving 1 GiB from the native sender without writing gave 15.3 MB/s against 14.3 with writing, so the disk is not the limit there. In the browser-to-browser run, time spent waiting on writes was far higher (88 s against 21 s), probably contention in the busy page; moving work into workers is worth testing. At 12 MB/s, 300 GB would take about 7 hours. Measure between two computers before judging.

## Not tested
- Visible Chrome beyond the one 1 GiB folder save; the table's runs were headless.
- WebView2 above 1 GiB.
- In a real folder: sizes above 1 GiB, an SSD, refused file names, overwriting, other locations (Downloads, drive root).
- Two computers, a real network, NAT, STUN or TURN, high latency.
- Wi-Fi loss, sleep, network change, ICE restart (resume here builds a new connection).
- Minimised for longer than about 80 seconds.
- The native sender reading from a disk file.
- Anything above 10 GiB. **Nothing here shows 300 GB readiness.**

## Failures seen
- Three runs in `results.jsonl` timed out: a leftover headless Edge from the Edge comparison still held the receiver's test profile. The runner now stops such processes.
- The `--no-write` runs show `ok: false` or an empty file by design.
- In the 10 GiB run the native side logged connected, disconnected, connected, disconnected, failed, without timestamps. The first disconnect recovered without the receiver recording a drop. The last two are probably the receiver closing at the end (not confirmed). The native side used the Wi-Fi address.

## Choice of desktop engine (proposed)
**webrtc-rs**, behind one interface: it worked with Chrome up to 10 GiB, used less than half the memory of the WebView2 option, keeps keys and file bytes out of page code, and does not depend on a window. Risks: it calls itself a release candidate, it accepts 64 KiB messages (Chrome 256 KiB), TURN is untested, and the unexplained disconnect above was this engine in its only 10 GiB run. WebView2 stays the fallback; it also passed.

## Dependencies
515 locked crate versions checked on OSV: one notice, `chrono` unmaintained (RUSTSEC-2026-0543), in the Tauri lock file only. `npm audit`: none.

## Run
The runner deletes its own throwaway browser profiles under `D:\passage-poc` after each run. Build output is about 1.7 GB in `D:\passage-target`.

Needs Node 24, Rust, Chrome. `npm install`, then build with `cargo build --release` in `native-sender/` and `tauri-sender/` with `CARGO_TARGET_DIR=D:\passage-target`.

```
node run.mjs --sender chrome|native|tauri --size 1024            # size in MiB
node run.mjs --sender native --size 256 --kill-at 0.4            # interruption
node run.mjs --sender native --size 1024 --folder                # real folder, one click
node run.mjs --sender native --size 1024 --folder --crash-receiver-at 0.5
```

# Step 9A experiments
Results and conclusions: `docs/BACKGROUND_AGENT.md`.

- `resume/`: what survives closing a receiving page. `node run.mjs` (visible Chrome, real folder, a few clicks) or `node run.mjs --opfs` (unattended). Raw lines, rehearsals included, in `resume/results.jsonl`.
- `agent/`: a stand-in background process and named pipe. `cargo build --release` with `CARGO_TARGET_DIR=D:\passage-target`, then `node run.mjs`.
