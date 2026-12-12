# Release checklist

Stage 15, 2026-12-12. Every item is **open** unless marked. Nothing has been deployed, published, signed or bought. Each paid or public step needs your explicit permission.

## A. Decisions only you can make (blocking)
- [ ] Final product name, and a check that it is free to use (the working name "Passage" is not cleared).
- [ ] Domain name; hosting provider; whether to run a relay (TURN) or accept failures on strict networks.
- [ ] Operator identity and country for the privacy policy and terms; minimum age; support address.
- [ ] Code-signing route and who holds the key. Updates: manual notice only, or automatic (own stage).
- [ ] App identifier (`dev.passage.desktop` is a placeholder; it cannot change after release).
- [ ] Whether uninstall deletes the app's data folder.

## B. Done in this stage
- [x] Production server with headers, health check and signaling in one process (`deploy/server.mjs`), tested on this computer (`npm run test:release`, 4/4).
- [x] Release builds refuse to compile without the website address (`PASSAGE_SITE`), verified with `cargo check --release`.
- [x] Configuration, hosting, installer/signing/updates, privacy and terms drafts, user guide written.

## C. Before a public release
Security (from SECURITY_LIMITATIONS.md):
- [ ] Outside review of the protocol and implementations.
- [ ] Two-computer and two-network tests; a real Windows Firewall prompt; a router that blocks local discovery.
- [ ] Restrict receive links to the project's own site (a link can point the app at any signaling address).
- [ ] Rate limit for plain requests in front of the server.
- [ ] Tests in real Firefox and Safari (the installed test builds could not be used); a screen-reader pass.
- [ ] Decide about speed (13 to 19 MiB/s large files; about 94 small files a second on one computer).

Build and package:
- [ ] Set real version numbers (all `0.0.0` now), publisher, icons, licence notices for dependencies.
- [ ] Full release build with `PASSAGE_SITE` set; install it on a clean Windows 11 account; first run; send and receive; start at sign-in; notifications; uninstall; reinstall; upgrade over an older version.
- [ ] Confirm test-only settings are inert in the release build.
- [ ] Obtain a signing certificate; sign installer and program; verify the signature; check SmartScreen behaviour.
- [ ] Update mechanism (if any): design, tests, key protection, rollback.

Hosting:
- [ ] Build and run the container (or chosen method) for real; TLS; WebSocket through the proxy; confirm headers on the real domain; HSTS only after HTTPS works; a restart test.
- [ ] Confirm what the host logs; set it down and update the privacy policy to match.
- [ ] Monitoring and an on-call route for `/health`.

Legal and support:
- [ ] Lawyer review of the privacy policy and terms; publish them on the site; link from the footer and the app.
- [ ] Download page, installation instructions and troubleshooting guide checked by someone who did not build it.
- [ ] A way to receive security reports (an address and a promise to respond).

Release day (each needs your permission):
- [ ] Publish the website; publish the installer; announce.
- [ ] Keep the previous version available; know how to take a release down.
