# ADDITIONAL MASTER REQUIREMENT: PERSISTENT BACKGROUND TRANSFER ARCHITECTURE

## 1. Core principle

The desktop application's graphical interface and transfer engine MUST have separate lifecycles.

The transfer engine must not depend on the desktop window remaining open.

Study Syncthing's architecture as a reference for persistent background operation, block-based file transfer, integrity verification, filesystem monitoring, connection recovery and transfer state management.

Do not blindly copy its architecture or assume its native networking protocol is compatible with browsers.

## 2. Dedicated background agent

Evaluate and implement a separate background process called Passage Agent.

Its responsibilities:

- Manage active transfers independently of the graphical interface.
- Maintain a persistent transfer queue.
- Persist transfer checkpoints.
- Manage peer connections.
- Continue transferring when the UI window closes.
- Reconnect after temporary network interruptions.
- Recover transfer state after application restart.
- Verify data integrity.
- Manage sender-side filesystem operations.
- Provide transfer status through authenticated local IPC.
- Support graceful shutdown.
- Restart automatically when configured.
- Notify the user of important transfer events.

The desktop UI must communicate with the agent through a secure local interface.

Do not expose privileged filesystem operations through an unauthenticated local API.

## 3. Background operation lifecycle

Support the following states:

- UI running, agent running.
- UI closed, agent running.
- UI reopened, agent already running.
- UI crashed, agent continues.
- Agent temporarily unavailable.
- Agent restarting.
- Computer restarted, agent recovers persistent state.
- User explicitly pauses all transfers.
- User explicitly quits and stops transfers.

Provide clear settings for:

- Start agent at user login.
- Continue transfers when the application window closes.
- Prevent sleep during active transfers, with explicit permission.
- Pause all transfers.
- Quit the application and stop the agent.

Default to a least-privilege user-level background process rather than an unnecessarily elevated system service.

Implement platform-appropriate process management.

For the initial Windows implementation, investigate Windows startup registration, tray operation, application shutdown and user-level background execution.

## 4. Transfer persistence

Transfer state must survive:

- Window closure.
- UI crashes.
- Agent restarts.
- Temporary network loss.
- Computer restarts, where recovery is possible.

Store the minimal state required for recovery.

Maintain:

- Transfer ID.
- Peer identity.
- File manifest.
- Source file identity.
- Chunk size.
- Verified chunks.
- Missing chunks.
- Checkpoint information.
- Destination status.
- Last known connection state.
- Completion status.

Do not rely solely on in-memory state.

Do not silently discard an incomplete transfer.

## 5. Browser receiver limitations

The browser must remain installation-free for the primary receiver experience.

However, do not pretend that a normal browser tab can guarantee background execution after being closed.

When the recipient disconnects:

- The sender's agent should remain available.
- Preserve verified transfer progress.
- Keep the invitation valid within its defined lifetime.
- Allow the recipient to reconnect.
- Authenticate the recipient again.
- Resume from verified progress.
- Never require retransmitting already verified chunks unnecessarily.

For users who require transfers to continue while both graphical applications are closed, offer a native desktop receiver with its own background agent.

## 6. Evaluate Syncthing explicitly

During technical research and the proof-of-concept phase, evaluate:

1. Running Syncthing as a separately managed background process.
2. Controlling it through its local REST API.
3. Packaging it as an optional native-to-native transfer engine.
4. Reusing architectural concepts without using its protocol.
5. Building a dedicated browser-compatible WebRTC transfer agent.

Compare:

- Browser compatibility.
- Large-file performance.
- Resume reliability.
- Memory consumption.
- CPU overhead.
- Packaging complexity.
- Maintenance.
- Licensing.
- Security.
- Operational complexity.

Do not adopt two transfer engines without demonstrating a clear product benefit.

The primary requirement remains reliable desktop-to-browser transfer without requiring the receiver to install software.

## 7. New acceptance test

A transfer is started using the desktop application.

The application window is closed.

The background agent continues transferring.

The recipient's browser remains open.

The transfer completes successfully and file integrity is verified.

Repeat the test after temporarily interrupting the network.

Also test the recipient closing the browser and returning later to resume the transfer.

Document which operations continue automatically and which require user reconnection.

---

# Impact on the plan

Written by Claude on 2026-12-11. Not part of the requirement above. No product code is built.

## Already designed, not built
| Requirement | Where |
|---|---|
| Secrets and queue survive a restart | SQLite with DPAPI: ARCHITECTURE section 6, SECURITY_THREAT_MODEL |
| Reconnect and continue from the last checked block | ARCHITECTURE sections 4 to 6 (tab stays open) |
| Recipient proves itself again | Recipient key, moved to Stage 12 |
| Stay awake during a transfer | ARCHITECTURE section 6; the permission setting is new |
| Background operation, notifications, resume after restart | FR-23, FR-25, FR-51; Stages 11 and 12 |
| Native desktop receiver | Stage 13 |

`transfer-core` does not depend on Tauri, and its sender is driven only by commands and events, so it can move into a separate process.

## New
| Requirement | Stage |
|---|---|
| Separate agent process, holding many transfers | 11 |
| Authenticated local IPC (new attack surface: who may connect, how the window and the agent prove themselves) | Design and threat model before 11 |
| Start at login, continue on window close, pause all, quit and stop, restart, tray | 11 |
| Stored connection state and destination status | 11 and 12 |
| Syncthing comparison | Before 10 |
| Close-window, network-loss and browser-return acceptance test | 11 and 12 |

## Step 9A results (2026-12-11)

Experiments and documents only. Approved on 2026-12-11; nothing marked proposed or designed is built. Code: `poc/resume/`, `poc/agent/`.

### 1. Resuming in the browser after closing

Chrome 158, a real folder on a hard disk, 512 MiB, closed at the halfway point, one run each. Pass: at least 90% reused and the file identical.

| How it was closed | Left in the folder | Reused | Click to continue | Pass |
|---|---|---|---|---|
| Reload | Target file, 0 bytes | Nothing | Yes | No |
| Tab closed | Target file, 0 bytes | Nothing | Yes | No |
| Browser closed normally | Target file, 0 bytes | Nothing | No\* | No |
| Browser process killed | `.crswap`, 276 MB | 263 MiB, finished file identical | No\* | Yes |

\* Permission remembered from an earlier click. This is not what a first-time recipient gets.

- Edge 158, private storage only: reload and tab close also discard the partial data.
- The later cases needed no click, probably because "Allow on every visit" was chosen at an earlier prompt (the choice was not observed).
- Reading `.crswap` works after a crash, but is undocumented browser behaviour. It cannot be the plan.
- **Pieces** (finished pieces are ordinary files, joined at the end): 8 pieces of 64 MiB took 10.4 s to write and 11.7 s to join; the result was identical. Joining needs about twice the file's space. At this rate 300 GiB would take about 2 hours to join (extrapolated, not measured).
- A single 512 MiB file took 5.6 to 6.8 s to close.

**A normal close loses the unfinished file. Section 5 cannot be met for one large file without pieces or a desktop receiver.**

| Choice | Closing the browser loses | Cost |
|---|---|---|
| A. Keep per-file resume (approved in Stage 2) | The unfinished file | None. Add a warning before closing |
| B. Pieces for large files | At most the current piece | About twice the space, and a join at the end |
| C. Desktop receiver (Stage 13) | Nothing, by design | Recipient installs |

**Chosen by the user (2026-12-11): offer both A and B; the recipient chooses.** Details approved with step 9A:
- Asked on the accept screen, only for files over 4 GiB, with nothing preselected.
- A: needs the file's size in free space; closing the browser restarts the file.
- B: needs about twice that, joins at the end, closing loses at most the current 1 GiB piece (size untested).
- The choice is fixed once that file starts. The page cannot check free space in the chosen folder; if joining fails, the pieces are kept so it can be retried.
- Everyone gets a warning before closing. C stays in Stage 13.

### 2. Syncthing

From its documentation (written for v2.1.0; latest release seen v2.2.0, which includes a security fix). Not installed, run or measured.

- Its protocol (BEP) runs over TLS 1.3 and identifies devices by certificate. The specification does not mention browsers. From general platform knowledge, not from these sources: web pages get no raw TLS socket, so a recipient's page cannot speak it.
- Both sides must be set up: it is continuous folder synchronisation, not a one-off send.
- REST API: API key, `127.0.0.1:8384` by default. Relays are on by default.
- Licence MPL-2.0: shipping its program means making its source available and keeping notices (not legal advice).

| | 1, 2. Run it, control by REST | 3. Optional native engine | 4. Reuse its ideas | 5. Own WebRTC agent |
|---|---|---|---|---|
| Browser recipient | No | No | Not applicable | Yes |
| Large-file speed, memory, CPU | Not measured | Not measured | Not applicable | Stage 3: 10 GiB at 17.7 MB/s, about 107 MiB sender memory |
| Resume | Keeps temporary files, 24 h by default | Same | We design it | Network drop tested in Stage 3 |
| Packaging and maintenance | Second program to ship and update | Two engines | None extra | One engine |
| Licence | MPL-2.0 duties | MPL-2.0 duties | None for ideas | Our dependencies |
| Security and operation | A second listener, key and relay settings | Two attack surfaces | Ours | Ours |

**Proposed:** 4 and 5. No benefit of a second engine has been demonstrated (Syncthing was not installed or measured), and it cannot serve the browser recipient. Ideas worth keeping: write to a temporary file and rename when complete (for the desktop receiver), hash every block, never write unchecked data into the destination.

### 3. Passage Agent and local connection (proposed design)

- One per-user process, no administrator rights, no Windows service. It owns the queue, the database, the secrets, files and connections. The window only shows state and sends commands. `transfer-core` runs inside it.
- Started by the window through a short-lived launcher, or at login if the user turns that on (per-user `Run` key).
- Local connection: a named pipe, one per signed-in session, with a permission list holding only that session (its logon SID), remote clients refused, and creation failing if the name already exists. The spike used the user's SID instead, which would also admit another session of the same user.
- The window checks which process owns the pipe before trusting it: same user, and the program in our install folder; a signature check once code signing exists (Stage 15, costs money). The agent checks the client the same way. Neither check is built.
- No localhost HTTP API: web pages and other users of the computer can reach local ports.
- Commands are narrow: create an invitation, pause, resume, cancel, quit. No command returns file contents to the client. Creating an invitation does take file paths from the client, and the agent cannot tell whether the user really picked them. The protection is who may connect, the process check, every invitation being shown to the user, and recipient approval. A program already running as the user is not stopped (threat model).
- Checkpoints are written as the transfer runs, so safety never depends on a shutdown message.

### 4. Windows

| Question | Finding | Evidence |
|---|---|---|
| Does a separate process outlive a crashed window? | Yes, and keeps working | Spike |
| And if the window's whole process tree is ended? | It dies, unless started through a launcher that has exited; then it survives | Spike |
| Only one agent? | A second one is refused by the pipe | Spike |
| Pipe limited to the user? | One permission entry, the current user. Refusal of another account is untested | Spike |
| Keeping awake | Request accepted. Not confirmed with `powercfg` (needs an administrator). It cannot stop lid-close or power-button sleep | Spike, Microsoft docs |
| Start at login | Per-user `Run` key; no timing guarantee, 260 characters. **Tried in Stage 11 (debug build):** turning the setting on wrote the entry, an agent started from the stored command stayed up past the 30 s idle limit, and turning it off removed the entry. No real Windows sign-in was performed. | Tested |
| Tray, single window | Tauri has a tray feature and a single-instance plugin | Tauri docs, not built |
| Shutdown and sign-out | Windows asks processes that have a window; what a windowless one receives is not settled | Microsoft docs |
| Computer restart, job objects | | Not tested |

Sources: docs.syncthing.net (BEP, REST, syncing, FAQ, relaying), the Syncthing LICENSE, Microsoft Learn (named pipe security, CreateNamedPipe, Run keys, SetThreadExecutionState, WM_QUERYENDSESSION), v2.tauri.app (tray, single instance, autostart).

### 5. What continues by itself (section 7)

| Event | Sender | Recipient | Status |
|---|---|---|---|
| App window closed or crashes | Agent continues | Nothing to do | Tested with a real transfer (Stage 11): window closed and window killed, files identical |
| Network drops, page open | Reconnects | Nothing to do | Tested only by killing the sender (Stage 3); real network loss untested |
| Recipient closes the tab or browser | Keeps the invitation | Opens the link again, may click to allow the folder, the unfinished file or piece restarts | Data loss tested; reconnecting designed |
| Sender computer restarts | Resumes if start at login is on, otherwise when the app is opened | Page open: nothing to do | Designed |
| Sender computer sleeps | Idle sleep prevented with permission; lid or power button still sleeps | Waits | Designed |
| Pause all, or quit and stop | Stops | Waits when paused; told the transfer ended when quit | Tested (Stage 11), from the window; the tray menu is untested |

## Stage 13 (2026-12-12): receiving and nearby in the agent

- A transfer this computer **receives** is owned by the agent like a sent one, so closing the window does not stop it. It is not carried on if the agent stops: the file in progress is removed on a deliberate Quit, and after a kill a placeholder and a `.passage-part` file stay in the chosen folder (not cleaned up yet).
- The window never names a folder. It asks Windows' own dialog through `pick_place`, gets a number back, and the agent receives the path only through that number (the same rule as picked files; a path in a request from the page is refused).
- Looking for devices nearby (`nearby on`) happens only while the Receive screen is open. Announcing happens only while a "send on this network only" transfer is waiting for someone.
- History holds, for a received transfer, the sender's typed name (up to 60 characters, unverified), sizes, counts, status and a note on why it ended. No link, code, secret or folder path.

