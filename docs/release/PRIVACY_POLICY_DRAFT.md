# Privacy policy (DRAFT)

**Draft written by the project, not reviewed by a lawyer. Do not publish as it stands.** Square brackets are things only you can fill in. Which laws apply (for example data-protection law where your users live) depends on who operates the service and where; get that checked.

Last updated: [date]. Operator: [name or company, address, contact email].

## The short version

Passage sends files directly from one device to another. The files go over an encrypted connection between the two devices. We do not receive them, cannot read them, and do not store them. We have no accounts and no analytics, and the website uses no third-party scripts, fonts or cookies.

## What we can see

**On the website and the connection service** (run by [operator], hosted by [provider]):

- Your **network (IP) address** and the time you connect. The connection service uses addresses in memory only, to limit abuse, and forgets them after about a minute. Our host ([provider]) may keep its own access logs under its own policy: [describe after choosing the host and its log settings].
- The **connection service passes messages between the two devices** to set up the direct link. These messages are sealed with a key that is in the invitation link and never sent to us, so we cannot read them. We cannot see file names, sizes or contents. We see that two connections talked, roughly when, and how large the sealed messages were.
- **The invitation link** is in the form `https://[domain]/r#...`. Everything after `#` stays in your browser and is not sent to our servers. Do not post the link publicly: whoever has it can try to connect.

**From a public address helper (STUN):** to find a path between devices, your browser or the app asks a helper run by Cloudflare (`stun.cloudflare.com`) for your public address. It sees your address. [Link to Cloudflare's policy.] The "Send on this network only" mode of the Windows app does not use it.

**The other person sees your network address**, because a direct connection needs it. Passage does not hide it. A VPN can.

## What stays on your device

In the **browser**: the invitation is kept in the tab's session storage so a reload can carry on, and closing the tab clears it. Nothing else is stored unless you choose "Keep my place" while receiving a large file. Then your browser keeps, until the transfer ends or you stop it: a key for that transfer, a handle to the folder you chose, and the progress.

In the **Windows app**: a history of recent transfers (up to 200: folder or file names, sizes, times, status), your settings, and, while a transfer you started is waiting or running, a state file with the transfer's secrets and the paths of the files, protected so only your Windows account can read it. It is deleted when the transfer ends. These are in `%LOCALAPPDATA%\Passage`. You can delete the history in the app, and uninstalling [does / does not] remove this folder.

Received files are saved where you choose. Passage never opens or runs them and does not scan them.

**On a local network:** if you choose "Send on this network only", the app announces that a transfer is waiting to other devices on the same network, including the invitation. Anyone on that network can see the announcement and could try to connect; you still compare a six-digit code and approve before anything is sent. Use it on networks you trust.

## What we do not do

We do not sell or share data, show ads, build profiles, use cookies or analytics, or require an account. We do not log invitation links, keys, file names or file contents because we never receive them.

## Your choices and rights

You can use the service without giving us anything beyond your network address. You can ask us what we hold about you ([contact]); because we keep no account or content, that is usually nothing beyond what our host's logs hold. [Add the rights and complaint routes that apply to your users' countries.]

## Children, changes, contact

[Age limit decision.] We will post changes here and change the date above. Contact: [email].

## For the reviewer: facts to keep true

Each statement above is backed by the code and tests listed in SECURITY_THREAT_MODEL.md and SECURITY_REVIEW.md. If a feature changes (an update check, a relay, analytics, crash reports), this policy must change first.
