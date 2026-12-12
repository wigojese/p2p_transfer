# Two-computer test (same network, no hosting)

Draft, 2026-12-12. Nothing here has been run yet. Record every result, including failures, in the table at the end. Do not mark anything passed that you did not see work.

## What this covers
The Windows app on two computers on one Wi-Fi or LAN, using nearby discovery and LAN-only mode (no server). It also covers the real Windows Firewall prompt and whether your router lets local discovery through.

## What this cannot cover
- **Browser on the second computer.** The dev site is plain HTTP on a LAN address, and browsers disable the crypto this app needs on such pages (only `localhost` and HTTPS count as secure). Browser-to-app across computers needs hosting or a tunnel and is a later test.
- Two different networks (needs a signaling server on the internet).
- Firefox and Safari (separate pass).

## Setup
Computers **A** and **B**: Windows 11, same network, both on a Private network profile. Note each one's Windows version and whether it is Wi-Fi or cable.

1. On A, in the project folder: `npm ci`, then `npm run build:desktop`.
2. Copy the debug program to B (USB drive or shared folder). Find it under the Cargo target folder, normally `target\debug\` (the file is named after the desktop package; look for the newest `.exe`). If B does not start it, B may lack WebView2 (Windows 11 normally has it); note the error.
3. Make test files on both computers: one 10 KB text file, one 100 MB file, one folder with 20 small files and a subfolder, one file with a non-English name (for example `тест ფაილი.txt`). Compute hashes for later comparison: `Get-FileHash <file> -Algorithm SHA256`.
4. Start the app on A and on B. **Watch for the Windows Firewall prompt on first start on each computer and write down its exact text and which choice you made.** Choosing "Private networks" is the intended path; also try the Cancel/deny path once on a fresh computer or after removing the rule, and note what the app tells the user.

## Tests
Use LAN-only mode for T1 to T8. Labels in the app may differ from the words below; write down what the screen actually says.

| # | Steps | Expect |
|---|---|---|
| T1 | Open the app on both. On A choose send, pick the 10 KB file. On B open the nearby list. | B appears in A's list (and A in B's) within about 10 s. Note the time. |
| T2 | A sends to B from the nearby list. Compare the confirmation codes shown on both screens. | Codes match; the code comparison is required in LAN mode; B must approve. |
| T3 | After approval, check B's saved file. | File arrives; SHA256 identical to the original; no `.passage-part` file left. |
| T4 | Send the 100 MB file A to B. Note time and the speed shown. | Hash identical. Speed is for the record only (one-computer results were 13 to 19 MiB/s). |
| T5 | Send the folder with subfolder. | Same structure and names, every file hash identical. |
| T6 | Send the non-English file name. | Name arrives intact. |
| T7 | Repeat T2 to T4 from B to A. | Same results in the other direction. |
| T8 | Send a file with the same name as one already in B's folder. | Existing file is not replaced; new file gets a different name. |
| T9 | Start the 100 MB send, then on A switch Wi-Fi off for 10 s and back. | The transfer ends with a clear message (a dropped connection ends the transfer, by design). Nothing is reported as saved, and no half file is left presented as complete. |
| T10 | Start a send, then Cancel on the sender; repeat with Cancel on the receiver. | Both sides show cancelled; no completed file appears. |
| T11 | Start a send and close B's window (agent keeps running). | Transfer continues and B shows the "files are saved" notification. |
| T12 | Wrong code: when the codes are shown, deny on B. | A is told it was declined; nothing is saved. |

## Network-condition checks
| # | Steps | Expect |
|---|---|---|
| N1 | Join one computer to a guest network or one with client isolation (AP isolation), if your router has it. | Nearby list stays empty; the app says it could not find devices rather than hanging. Record the message. |
| N2 | Put A on Wi-Fi and B on cable (same router). | Note whether discovery works. Some routers treat the two as separate segments. |
| N3 | Turn off the firewall exception for the app (Windows Security, Firewall, Allowed apps), restart the app. | Discovery or transfer fails; note whether the app explains why. Restore the rule afterwards. |
| N4 | Disconnect from the network entirely, open the app. | Clear "no network" state, no crash. |

## After testing
- Record outcomes below. For each failure keep: the step, the exact on-screen text, the time, and whether it repeats.
- Remove any firewall rules you added by hand and delete the received test files.
- Update `docs/PROJECT_STATE.md` and the first unchecked item in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) only with what was actually seen.

## Results
| # | Result (pass / fail / not run) | Notes |
|---|---|---|
| Firewall prompt | | |
| T1 | | |
| T2 | | |
| T3 | | |
| T4 | | |
| T5 | | |
| T6 | | |
| T7 | | |
| T8 | | |
| T9 | | |
| T10 | | |
| T11 | | |
| T12 | | |
| N1 | | |
| N2 | | |
| N3 | | |
| N4 | | |
