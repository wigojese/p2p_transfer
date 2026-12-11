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

Written by Claude on 2026-12-11. Not part of the requirement above. Nothing here is built.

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

## Conflict to settle before Stage 10
Section 5 asks that verified chunks are not sent again after the recipient closes the browser, and section 7 tests it. The approved Stage 2 decision is resume per finished file: an unfinished file restarts. A browser writes to a temporary file until the file is closed (TECH_RESEARCH section 1). Whether partial data can be recovered after closing the tab is **untested**. Stage 10 builds the chunk protocol, so this should be tried first.

## Syncthing: to research
Options: (1) run it as a managed process, (2) control it through its REST API, (3) package it as an optional native-to-native engine, (4) reuse its ideas only, (5) our own WebRTC agent. Compare browser compatibility, large-file speed, resume, memory, CPU, packaging, maintenance, licence, security and operation. No facts collected yet. A second engine needs a clear, demonstrated benefit.

## Step 9A, before Stage 10 (approved; documents and experiments only)
1. Experiment: close the receiving tab partway through, reopen, and try to continue the same file.
2. Syncthing comparison from primary sources.
3. Agent and local IPC design, with threat model changes.
4. Windows check: startup registration, tray, window close, shutdown, sleep.
