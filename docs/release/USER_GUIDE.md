# Passage user guide (DRAFT)

Written 2026-12-12 from what was tested on one Windows 11 computer. Screens and wording may change before release. Where something has not been tried on other computers, it says so.

## What you need

- **To send from the website:** Chrome or Edge on a computer. Keep the tab open until the transfer ends.
- **To receive in a browser:** Chrome or Edge (they can save straight into a folder you choose). Other browsers show a message asking you to use one of these. Firefox and Safari have **not** been tested.
- **The Windows app (optional):** Windows 11, 64-bit. It can send and receive, keep sending after you close its window, and receive from a link or a device nearby. It is not available for macOS, Linux, phones or tablets.

## Install the Windows app

1. Download `Passage-Setup.exe` from [the download page: address to be set].
2. Open it. Windows may ask you to confirm the publisher. [If the installer is not signed, Windows SmartScreen will warn "unrecognised app": choose "More info", then "Run anyway", only if you downloaded it from our site.]
3. Passage appears in the Start menu. It starts when you open it; it does **not** start at sign-in unless you turn that on in Settings.

Uninstall: Settings > Apps > Installed apps > Passage > Uninstall. [Your history and settings in `%LOCALAPPDATA%\Passage` are/are not removed.]

## Send files

1. Open the website's Send page (or the app). Choose files or a folder.
2. Choose who it is for. Leave "Ask me before sending" on unless you fully trust everyone who might get the link.
3. Press **Create link** and send the link to the other person through a chat or email you trust. The link is private: whoever has it can try to connect.
4. When the other person opens it, you both see a **six-digit code**. Check by voice or another channel that the codes are the same, then press **It matches** (on the app, both people press it).
5. Wait until it says it has finished. Closing the browser tab stops a browser send. The app can keep sending if you close its window (the default), and shows a notification when done.

You can pause, cancel, or revoke the link at any time. A link stops working after 24 hours.

## Receive files

1. Open the link you were given. (In the Windows app: choose **Receive**, paste the link, or pick a device shown as sending nearby.)
2. Compare the six-digit code with the sender, then press **It matches**.
3. Look at what is offered (number of files and total size). Choose **a folder**, then accept.
4. Wait for **Saved**. Files with the same name as an existing file are numbered, never replaced. Do not open files from people you do not trust.

Large files: for files of 256 MiB and over, the browser offers **Keep my place**, which lets a transfer carry on after you reload or close the tab. It needs about twice the file's size in free space while it works.

## On one network (Windows app)

**Send on this network only** sends without the internet-facing connection service. The other person must be on the same network and uses **Receive**, then picks your device from the list. Use only on networks you trust: it announces your waiting transfer to every device on that network. Windows Firewall may ask whether to let Passage use the network; allow private networks. (A Firewall prompt has not been observed or tested across computers.)

## Troubleshooting

| What you see | What to try |
|---|---|
| "Open this link in Chrome or Edge" | Your browser cannot save to a folder. Use Chrome or Edge, or the Windows app. |
| Stays on "Connecting" or "Couldn't connect directly" | Some networks (company networks, some mobile networks, strict firewalls) block direct connections. Try another network, turn off a VPN on both sides, or ask the other person to use the Windows app on the same network. Passage has no relay server, so it may be impossible on some networks. |
| "This link expired" or "Link revoked" | Ask the sender for a new link. |
| "Someone else is already using this link" | A link works for one person. Ask for a new one. |
| Codes do not match | **Stop.** Do not approve. Something is wrong (or you are on the wrong link). Cancel and ask for a new link. |
| Transfer interrupted / "Waiting for the other side" | The connection dropped. If both sides stay open it carries on by itself. A browser sender must keep its tab open. |
| Not enough space / "folder problem" | Free disk space or choose another folder, then ask the sender to start again. |
| The app does not start sending after Windows restarts | Turn on "Start in the background when you sign in to Windows" in Settings. A transfer waiting before a restart carries on only if the app is running again. |
| Windows Firewall prompt | Allow on private networks for "on this network" mode. |
| A half-written file such as `name.passage-part` in a folder | A receive was stopped by force. Delete it, then receive again. |

If something else goes wrong, note the time, what you pressed, and the message, and contact [support address]. Do not send the invitation link or file contents.

## Privacy in one paragraph

Files go directly between the two devices, encrypted. We do not receive them. We see network addresses (the connection service forgets them within about a minute; our host may keep logs). See the privacy policy.
