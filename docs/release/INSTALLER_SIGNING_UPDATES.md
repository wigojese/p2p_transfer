# Windows installer, signing and updates

Stage 15 draft, 2026-12-12. **No installer has been built, nothing is signed and no update server exists.** Building the installer needs the NSIS tool, which Tauri downloads on first use; that is installing a tool, so it waits for your permission.

## 1. Installer

- Format: NSIS setup program, already selected in `apps/desktop/src-tauri/tauri.conf.json` (`bundle.targets: "nsis"`). Per-user install by default is the least-privilege choice (matches the background agent's rule: no administrator rights). To be confirmed in the Tauri settings when the first installer is built.
- The window uses Microsoft's WebView2. Windows 11 includes it; for older systems the installer can fetch it. Not tested here (this computer is Windows 11).
- Build command once permitted: `PASSAGE_SITE=https://<production domain> npm run tauri -w @passage/desktop -- build` (a release build; it refuses to compile without `PASSAGE_SITE`).
- Product name, identifier (`dev.passage.desktop`), version (`0.0.0`), publisher and icons are placeholders. The identifier names the per-user data and the start-at-sign-in entry and **must not change after the first public release**, or old installs will not be recognised. Decide before building.
- The installer must remove the program and its start-at-sign-in entry on uninstall. Not yet tested. Decide whether uninstall also offers to delete `%LOCALAPPDATA%\Passage` (history, settings, unfinished-transfer state).

## 2. Signing plan

An unsigned installer shows Windows SmartScreen warnings, and many people will not run it. Options, to be verified with the providers before choosing (none verified here):

| Option | Notes |
|---|---|
| Certificate from a public certificate authority | Needs a verified person or organisation, an annual cost, and care with the private key. Reputation with SmartScreen builds over time. |
| A cloud signing service from Microsoft or another provider | Avoids holding the key yourself; eligibility depends on the country and kind of organisation. |
| Microsoft Store | Different packaging and review; not planned. |

Rules whatever is chosen: the signing key is never in the repository, never on a shared build machine without protection, and a person (you) approves each release signing. Sign both the installer and the program inside it. After signing, check the signature with Windows' own tool and by opening the file's properties.

## 3. Updates

Why updates matter here: the app is the part of the system that touches your files, so security fixes must reach people.

**Recommended for the first release: no automatic installation.** The app (or the website) tells the person that a newer version exists and links to the download page; the person installs it. Reasons: an automatic updater is a powerful channel (whoever controls it controls every install), it needs a signing scheme and an update server we do not have, and it has not been designed or tested.

If you want automatic updates later: Tauri has an updater that checks a signature on each update, with its own update-signing key (separate from the Windows code-signing certificate). Requirements to design first: where the update files live, how the key is protected, what the check sends (version only, no identifier), how a failed or interrupted update recovers, how a transfer in progress is handled (the agent keeps transfers; it must not be killed mid-transfer without saying so), and how to stop a bad release (revoke). Added as a later stage with its own tests.

The version check, if added, must send nothing but the request itself: no identifier, no counts. It is a decision for you whether the app checks at all (default off is the most private).

## 4. Before the first public build

See RELEASE_CHECKLIST.md.
