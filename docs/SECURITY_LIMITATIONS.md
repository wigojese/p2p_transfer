# Security limitations

Stage 14, 2026-12-12. What Passage does **not** protect against, what has **not** been verified, and what a person should know before relying on it. Read with [SECURITY_THREAT_MODEL.md](SECURITY_THREAT_MODEL.md) (what is protected and how) and [SECURITY_REVIEW.md](SECURITY_REVIEW.md) (what was checked in Stage 14 and what came of it).

Plain words first. Passage is built so that nobody except the two people (and their devices) can read what is sent, and so that a stranger cannot put files on your computer. It is **not** an anonymity tool, **not** a virus scanner, and has **not** had an outside security review.

## 1. What is not protected

| Limit | What it means |
|---|---|
| Your address is visible to the other side | A direct connection shows each device's network address to the other. Use a VPN if that matters. Passage does not hide it. |
| The link is the key | Anyone who gets the link (before it is used, or while a sender is waiting) can try to connect. With "Ask me before sending" on, the sender still has to approve, after comparing a six-digit code by voice. With it off, whoever connects first receives the files. |
| The six-digit code only helps if people compare it | A person who clicks "It matches" without comparing gives a middleman a one in a million chance, but also gives away the protection. |
| Received files are not scanned | A file can be harmful. Passage never opens or runs a file. Windows' own protection applies to what you open. |
| A compromised computer defeats everything | Malware on either computer can read the files, the saved state and the keys in memory. |
| A website that serves altered code | In a browser the page's code comes from the site. If the site's host is compromised, or serves different code to one person, the page can leak what it handles. The desktop app does not have this weakness; it has others (below). |
| The signaling server sees who connects and when | It sees network addresses, timing and message sizes, not names, file names, sizes or contents (those are sealed, or sent on the direct connection). |
| The public address helper (STUN) sees each device's address | The browser and app ask it by default. LAN-only mode does not. |
| Names of files are visible to the person you send to | Obviously. And a sender can offer a deceptive name; Passage cleans names (see below) but cannot judge them. |

## 2. Things that were not verified

Never read these as "works": they are untested, and the document says so on purpose.

- **Two computers or two networks.** Everything was run on one computer. NAT, firewalls, carrier networks, routers that block local discovery and a real Windows Firewall prompt are untested.
- **Other browsers.** Chrome and Edge only. The installed Firefox and WebKit builds could not be driven by this version of the test tool (Firefox) or have no WebRTC (Playwright's WebKit for Windows), so Firefox and Safari are **not tested**. The site tells a browser that cannot save to a folder to use Chrome or Edge (tested in that WebKit build; this does not say how Safari behaves).
- **Assistive technology.** Accessibility was checked by script (names, headings, landmarks, contrast, focus rings, touch size, reflow, reduced motion). A screen reader, voice control and switch use were not tried by a person.
- **Large files.** Nothing over 10 GiB, by decision; Stage 14 tests stayed at or under 256 MiB. "Works for 300 GB" is not claimed.
- **Other Windows accounts, Windows versions below 11, ARM.**
- **Disk-full, drive removal, restart during a transfer, permission removed from a folder.**
- **An attacker on the local network,** beyond the unit tests of hostile announcements and the hub's limits. Not tested: a second device trying to register on a sender's hub, hub behaviour under load.
- **Cryptographic review by someone else.** The protocol uses standard primitives (HKDF-SHA-256, AES-256-GCM, HMAC-SHA-256, SHA-256, BLAKE3) in a combination designed here. It has had only the project's own review and tests. **Get an outside review before public release.**

## 3. Accepted risks

| Risk | Why accepted |
|---|---|
| The invitation secret is kept in the receiving tab's session storage so that a reload can carry on | Needed for "Keep my place". Script injection into the page would reach it; the page's security policy (own scripts only, no inline script) is the defence, and it is checked in Chromium and WebKit. Closing the tab clears it. |
| The browser recipient stores a key and folder handle in IndexedDB when "Keep my place" is on | Needed to return after a closed tab. A person who can use that browser profile can use it. Records that are abandoned never expire (known, listed in PROJECT_STATE). |
| The desktop sender keeps its secrets and the paths of the files in a state file | Protected with Windows DPAPI for the signed-in user, deleted when the transfer ends. Another program running as the same user can read it. |
| The app connects to the signaling address named in a receive link | The link is what the sender created; a link made by an attacker can point the app at an address of their choice (including one on your network). Nothing is sent except sealed messages that the attacker, who lacks the secret, cannot read; but the app does open the connection. The fix is to allow only the project's own site in receive links; that waits for the production address (Stage 15). |
| Rooms can be used up by many addresses | The server limits rooms (5000), connections per address (30 open, 60 a minute) and failed joins (10 a minute), in memory. A large coordinated attack could still fill it. Production needs a request-rate limit in front (Stage 15). |
| A sender who is a stranger can offer many large files | The recipient sees the count and total size before accepting. A disk can still be filled by what the person accepted; Neither the website nor the app checks free space before accepting (the page states how much is needed). |
| Browser senders also send hidden and system files | A browser cannot see those attributes. The desktop sender leaves them out. |
| Two devices announcing nearby look the same in the list | Nearby devices are shown generically on purpose (nothing about the person is announced). The code is the check. The list is capped at 20. |
| A receive killed by force leaves a placeholder and a `.passage-part` file in the folder | Never overwrites; the partial file is visible and can be deleted. |
| The desktop sender's "Quit" is final | By design: a person who quits ends the transfer. |

## 4. What the review found and changed

See [SECURITY_REVIEW.md](SECURITY_REVIEW.md). Two issues in nearby discovery were fixed and tested; the others are limits listed here or measurements that need follow-up.

## 5. Before a public release

1. An outside review of the protocol and the two implementations.
2. Two-computer and two-network tests, including a real Windows Firewall prompt and a router that blocks local discovery.
3. Production headers on the website (see SECURITY_REVIEW.md, section 6) and a rate limit in front of signaling.
4. Restrict receive links to the project's own site; signed installer; update mechanism that verifies signatures.
5. Tests in Firefox and Safari with real browsers of the right versions; a screen-reader pass.
6. A decision on speed (measured 13 to 19 MiB/s on one computer, cause unknown) and on thousands of small files (about 90 per second on one computer).
