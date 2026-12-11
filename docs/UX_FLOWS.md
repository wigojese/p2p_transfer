# UX flows and screen map

Stage 5, 2026-12-11. Status: **approved** (2026-12-11). Prototype: `design-samples/screens.html` (open in a browser; add `#<id>` to jump to a screen). Sample data only. Looks are superseded by Crossing (`DESIGN_SYSTEM.md`).

## Sender (Windows app)

```mermaid
flowchart TD
  select["Choose files<br/>s-select"] --> review["Review list<br/>s-review"] --> invite["Create link<br/>s-invite"] --> waiting["Wait for them<br/>s-waiting"]
  waiting -->|revoke| revoke["Confirm revoke<br/>s-revoke"] --> select
  waiting -->|approval on| approve["Compare codes<br/>s-approve"]
  waiting -->|approval off| sending["Sending<br/>s-sending"]
  approve -->|codes match| sending
  approve -->|codes differ| mismatch["Codes differ<br/>s-mismatch"] --> invite
  sending <--> paused["Paused<br/>s-paused"]
  sending <--> lost["Reconnecting<br/>s-lost"]
  sending --> changed["File changed<br/>s-changed"] --> sending
  sending -->|cancel| cancel["Confirm cancel<br/>s-cancel"] --> select
  sending -->|close app| quit["Confirm quit<br/>s-quit"]
  sending --> finishing["They are saving<br/>s-finishing"] --> done["Done<br/>s-done"]
```

Sending from the browser (D2) has the same steps in a browser frame: `b-review`, `b-invite`, `s-browser` (waiting), `b-approve`, `b-sending`. It cannot resume after a reload, and the prototype does not repeat the paused and ending screens for it.

## Recipient (Chrome or Edge)

```mermaid
flowchart TD
  open{browser can save to disk?} -->|no| compat["Browser not supported<br/>r-compat"]
  open -->|yes| landing["Opening page<br/>r-landing"] -->|Connect| connecting["Connecting<br/>r-connecting"]
  connecting -->|nobody answers| offline["Sender not connected<br/>r-offline"]
  connecting -->|networks block it| nodirect["No direct connection<br/>r-nodirect"]
  connecting -->|sender answers| ended["Expired, revoked or in use<br/>r-expired, r-revoked, r-inuse"]
  connecting -->|approval on| code["Read out the code<br/>r-code"]
  connecting -->|approval off| rev["Accept or decline<br/>r-review"]
  code -->|approved| rev
  code -->|refused| refused["Not approved<br/>r-refused"]
  rev -->|decline| declined["Ended<br/>r-declined"]
  rev -->|accept| folder["Choose folder<br/>r-folder"] --> receiving["Receiving<br/>r-receiving"]
  receiving <--> paused["Paused<br/>r-paused"]
  receiving <--> lost["Reconnecting<br/>r-lost"]
  receiving --> problems["Disk, folder or check problem<br/>r-disk, r-permission, r-corrupt"] --> receiving
  receiving -->|tab closed, link reopened| back["Back after closing<br/>r-return"] --> receiving
  receiving -->|cancel| cancel["Confirm cancel<br/>r-cancel"] --> declined
  receiving --> finishing["Finishing<br/>r-finishing"] --> done["Saved<br/>r-done"]
```

After a reload or reopening, the page connects and proves its recipient key; no new code comparison.

## The 18 screens from the instruction

| # | Screen | Prototype id |
|---|---|---|
| 1 | Landing page | `w-home` |
| 2 | File selection | `s-select` |
| 3 | File preparation (listing only; hashing happens while sending) | `s-review` |
| 4 | Create invitation | `s-invite` |
| 5 | Waiting for recipient | `s-waiting`, `s-browser` |
| 6 | Recipient invitation page | `r-landing` |
| 7 | Incoming confirmation | `r-review` |
| 8 | Destination selection | `r-folder` |
| 9 | Connecting | `r-connecting` |
| 10 | Active transfer | `s-sending`, `r-receiving` |
| 11 | Paused | `s-paused`, `r-paused` |
| 12 | Reconnecting | `s-lost`, `r-lost` |
| 13 | Verifying and finishing | `s-finishing`, `r-finishing` |
| 14 | Completed | `s-done`, `r-done` |
| 15 | Failed | `s-changed`, `r-offline`, `r-expired`, `r-revoked`, `r-inuse`, `r-refused`, `r-nodirect`, `r-disk`, `r-permission`, `r-corrupt` |
| 16 | Browser compatibility | `r-compat` |
| 17 | Privacy and connection details | `w-privacy` |
| 18 | Desktop download | `w-download` |

**No separate "Verifying files" screen:** pieces are checked as they arrive and saved files are not read back, so screen 13 is the finishing wait.

Added beyond the list: `w-receive` (paste a link), `s-approve`, `s-mismatch`, `r-code`, `r-return`, and the confirmation steps `s-revoke`, `s-cancel`, `s-quit`, `r-cancel`.

## Order rules that the product must keep
1. Opening a link does nothing until **Connect** is pressed.
2. With approval on, nothing about the files (not even a name or size) appears before the sender approves.
3. Nothing is written before **Accept**.
4. "Checked" means data matched; "Saved" only after the browser has closed the file.

## Built in Stage 8
All screens above exist in the product with sample data; `/preview` (development only) opens each by id. Dialogs are native modal dialogs; status changes are announced.

## Built in Stage 10
Review, folder, transfer, pause, finish and the problem screens now run on real files in the browser. Differences from the samples: a changed or unreadable file is skipped and listed ("Finished, with files missing"), with no offer to send a new version; a lost connection ends the transfer.

## Built in Stage 11 (Windows app)
Choose or drop, name and approval, link, code, progress with pause and cancel, and the result run on real files. The window has three places: New transfer, Transfers and Settings. Closing the window keeps sending; with that setting off, closing asks first. The tray offers Open Passage, Pause all, and Quit and stop transfers.

## Not covered by the prototype
Dialog focus trapping and screen reader announcements (built and tested in Stage 8); the browser's own folder picker, permission and leave-page prompts; transfer history in the app; the "can run code" warning in `r-review`.
