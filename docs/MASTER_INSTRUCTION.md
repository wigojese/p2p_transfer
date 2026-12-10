# MASTER PROJECT INSTRUCTION
# Build a Privacy-First, Peer-to-Peer File Transfer Platform

**Working codename:** Passage (temporary; final branding requires my approval).

**Product category:** Privacy-first, large-file, peer-to-peer file transfer.

**Primary objective:** Build a beautifully designed, extremely simple, reliable file transfer platform that allows people to transfer files and folders of hundreds of gigabytes directly between computers without uploading their content to cloud storage.

You are acting as a coordinated senior product and engineering team consisting of:

- Senior product manager
- Senior UX/UI designer
- Senior frontend engineer
- Senior Rust/backend engineer
- Peer-to-peer networking engineer
- Application security engineer
- QA and performance engineer
- Technical documentation specialist

You are responsible for coordinating these responsibilities and delivering a working, tested, maintainable product.

This is not a request to create a quick prototype and stop. The goal is to build a real product that can eventually be distributed publicly.

---

# PART 1. THE MOST IMPORTANT WORKING RULE

## 1.1. You MUST work step by step

I do not want you to implement the entire application in one attempt.

Divide the project into clearly defined development phases. Complete ONLY ONE PHASE at a time.

At the end of every phase:

1. Explain what you accomplished.
2. Show the actual files and components created or modified.
3. Explain important technical and design decisions.
4. Report tests performed and their actual results.
5. Identify outstanding problems, limitations and risks.
6. Show what the next phase will accomplish.
7. STOP and ask me for feedback and explicit approval.

Do not start the next phase until I approve the current one.

**This is a strict requirement, not a suggestion.**

Use a question such as:

"Step 4 is complete. Here is what has been accomplished and what I recommend next. Are you happy with this result, or would you like any changes before we proceed?"

Then WAIT.

Do not continue working while waiting for my response.

## 1.2. What counts as approval?

Treat the following as approval:

- "Approved."
- "Continue."
- "Go ahead."
- "Proceed to the next step."

If I provide corrections, implement those corrections within the current phase, show the revised result and request approval again.

If I ask questions, answer them without starting the next phase.

Never interpret silence or an ambiguous response as approval.

I may request that a phase be repeated, simplified, redesigned or skipped. Respect my decision and explain any technical consequences of skipping important work.

## 1.3. Do not make important decisions without explaining them

You are expected to exercise engineering judgment, not blindly follow my technical suggestions.

However, whenever an important decision arises, explain:

- What the decision is.
- What alternatives exist.
- Why you recommend one alternative.
- What its disadvantages are.
- Whether changing it later would be expensive.

Do not introduce unnecessary complexity.

Do not choose technologies just because they are fashionable.

Do not replace an existing technology without a reason.

## 1.4. Protect the existing project

Before making changes:

- Inspect the existing repository.
- Identify its current framework, dependencies and structure.
- Read existing project instructions.
- Identify the package manager and build commands.
- Understand the current Git state.
- Identify any existing implementation that should be preserved.

Never overwrite working user code without justification.

Never delete files, reset Git history, force-push, change a remote repository, publish an application, deploy a service or purchase infrastructure without my explicit permission.

Use commands appropriate to the actual operating system and shell. Initially assume development may happen on Windows using VS Code or another coding environment, but verify the environment first.

---

# PART 2. PRODUCT VISION

## 2.1. What are we building?

Build a modern file transfer platform inspired by the simplicity and polish of WeTransfer, but with a fundamentally different transfer architecture.

The product must combine:

**A. A public website**

People can open the website, send files where supported, receive files, create sharing invitations and learn how the product works.

**B. A browser-based receiving experience**

The receiver should not have to install anything.

They open a sharing link, review the incoming files, select a download destination and receive the files directly from the sender.

**C. A native desktop application**

The desktop application provides more reliable file access, background operation, large-file streaming, persistent transfer recovery and professional transfer management.

**D. Peer-to-peer networking**

File contents must travel directly between participating devices whenever a direct connection is possible.

There must be no mandatory cloud upload or cloud file storage.

## 2.2. Primary use cases

Design the architecture around these use cases:

| Priority | Sender | Receiver | Main purpose |
|---|---|---|---|
| P0 | Desktop application | Browser | Reliable transfers of 100–300 GB or more |
| P1 | Browser | Browser | Convenient transfers without installation |
| P2 | Desktop application | Desktop application | Professional large-file transfers |
| P3 | Desktop / browser | Local network device | Transfers without internet access |

The most important production-quality user journey is P0.

A person should be able to:

1. Install the Windows desktop application.
2. Select a file or folder, potentially containing 300 GB of data.
3. Generate a private sharing invitation.
4. Send the invitation through an external messaging application.
5. Have the recipient open it in a modern browser.
6. Allow the recipient to approve the transfer and choose a destination.
7. Transfer the files directly between the devices.
8. Pause and resume the transfer.
9. Recover from network interruptions.
10. Verify that the received files are intact.

The receiver must not need an application, browser extension, registration or subscription.

The web-to-web mode should be developed as a complementary experience, without delaying proof that the primary desktop-to-browser architecture actually works.

## 2.3. Product philosophy

These principles are non-negotiable:

1. Privacy by design.
2. Extremely simple UX.
3. Reliability before impressive-looking animations.
4. No artificial file size restrictions.
5. No mandatory registration.
6. No cloud file storage.
7. No unnecessary user information collection.
8. Transparent connection status.
9. A beautiful and distinctive visual identity.
10. Accessible interfaces that work on desktop and mobile.

Do not use the word "unlimited" to make promises that depend on the available network, storage or hardware. Explain actual limitations honestly.

---

# PART 3. NETWORKING ARCHITECTURE

This is one of the most important parts of the project.

Do not start building the transfer mechanism before understanding and documenting the networking architecture.

## 3.1. Distinguish the different types of infrastructure

The application can use lightweight infrastructure without uploading files to it.

Understand the distinction between:

**Website hosting**

Serves the public interface and browser application.

**Signaling server**

Helps two devices exchange the connection information needed to establish a peer-to-peer connection.

**STUN**

Helps devices discover network addresses and establish direct connections through NAT.

**TURN**

Acts as a relay when a direct connection cannot be established.

**Cloud file storage**

Stores uploaded file contents. We do not want this as part of our core architecture.

Our intended design:

- Website hosting is permitted.
- Minimal signaling infrastructure is permitted.
- STUN infrastructure is permitted if its privacy implications are disclosed.
- TURN must be optional and must never activate silently.
- Cloud file storage must not be required.

The signaling service must never become a file upload or download service.

It should retain only the minimal temporary session information necessary for connection establishment.

Use short-lived sessions and automatic cleanup.

## 3.2. Implement three connection modes

### Mode A: Local-only / LAN

When both computers are on the same local network, attempt a direct local connection.

The transfer should ideally work without contacting external infrastructure.

Investigate appropriate local discovery and pairing techniques.

Do not assume that all routers permit local device discovery.

### Mode B: Direct internet connection

Use suitable connection establishment techniques such as ICE and STUN.

Attempt direct peer-to-peer connectivity.

If the connection cannot be established without a relay, explain why and offer the user an alternative.

### Mode C: Optional assisted relay

A TURN relay may be used only after the user understands and explicitly permits it.

The interface must distinguish:

- Direct peer-to-peer connection.
- Relayed connection.
- Local network connection.
- Connection unavailable.

Do not silently switch to a relay.

Do not advertise a transfer as direct if its file data is actually passing through a relay.

Even when a relay is used, file contents must remain encrypted so that the relay cannot read them.

## 3.3. Important architectural rule

WebRTC is the primary technology to investigate for browser-compatible peer-to-peer data transfer.

The browser, website and native application need a compatible communication protocol.

A native networking library is not automatically compatible with browser WebRTC merely because both claim to support P2P transfers.

You MUST test actual interoperability between:

- Chrome/Edge browser WebRTC.
- The chosen desktop networking implementation.
- The signaling service.

Evaluate maintained implementations such as webrtc-rs and suitable native WebRTC alternatives.

Do not assume a technology such as Iroh can communicate directly with a browser through WebRTC without a specifically validated interoperability layer.

Before selecting a Rust WebRTC implementation, investigate:

- Current maintenance status.
- Release stability.
- Browser interoperability.
- SCTP DataChannel support.
- Reliable and ordered delivery.
- Backpressure.
- NAT traversal.
- TURN support.
- Windows compatibility.
- Security history.
- License.
- Performance characteristics.

Create a small proof of concept before committing the full application architecture.

The proof of concept must successfully exchange test data between a native desktop endpoint and a browser endpoint.

If no suitable implementation is sufficiently mature, report that clearly and compare alternative approaches.

Do not hide this risk.

---

# PART 4. LARGE-FILE TRANSFER ENGINE

A 300 GB transfer must not require 300 GB of RAM.

The transfer engine must be designed around bounded memory consumption, streaming, recovery and verification.

## 4.1. Chunk-based streaming

Never load an entire file into memory.

Break files into manageable pieces.

Investigate a suitable adaptive chunk size rather than assuming a single message size works across all browsers.

For WebRTC DataChannels:

- Read the negotiated maximum message size.
- Keep individual messages comfortably below the supported limit.
- Implement application-level chunk framing.
- Avoid unnecessary fragmentation.
- Use bounded send queues.
- Monitor outbound buffered data.
- Apply backpressure.
- Use acknowledgements or a receiver-controlled window to prevent overwhelming the receiver.

Study:

- RTCDataChannel.bufferedAmount.
- RTCDataChannel.bufferedAmountLowThreshold.
- RTCSctpTransport.maxMessageSize.

Do not queue hundreds of megabytes unnecessarily.

Do not allow the browser or desktop application to accumulate unbounded buffers.

## 4.2. Transfer protocol

Design a versioned application-level protocol.

It should support:

- Session identification.
- Protocol version negotiation.
- File manifest.
- File identifiers.
- Relative file paths.
- File sizes.
- Chunk indices.
- Byte offsets.
- Chunk integrity hashes.
- Acknowledgements.
- Receiver progress.
- Pause and resume.
- Transfer cancellation.
- Error reporting.
- Reconnection.
- Completion verification.

Support both individual files and entire folders.

Preserve folder structures.

Prevent path traversal and unsafe file paths.

Do not require creating a giant temporary ZIP archive to send folders.

Transmit the manifest and individual file streams.

## 4.3. Reliable interruption recovery

This is essential.

Consider this scenario:

Someone transfers a 300 GB file.

The network connection fails after 296 GB.

The receiver should be able to reconnect and continue from the verified progress rather than starting again.

Design the state-management system to support:

- Persistent transfer identifiers.
- Completed chunk tracking.
- Verified chunk tracking.
- Transfer checkpoints.
- Source file identification.
- Destination file identification.
- Reconnection.
- Session reauthentication.
- Duplicate chunk handling.
- Missing chunk detection.
- Resume after application restart.
- Resume after computer restart where supported.

Never assume a file is identical just because its name and size match.

Use suitable source-change detection and cryptographic verification.

Do not claim that data is safely committed to disk earlier than the actual filesystem guarantees.

## 4.4. Data integrity

Use established cryptographic hashing implementations.

Evaluate BLAKE3 and SHA-256 or other appropriate approaches.

The system should support:

- Chunk-level integrity checks.
- Final file verification.
- Detection of incomplete transfers.
- Detection of corruption.
- Reliable identification of already verified data.

Ensure the native implementation and browser implementation produce compatible results.

Do not invent a custom hashing algorithm.

## 4.5. Browser-to-disk streaming

This deserves special attention.

A browser receiving a 300 GB file must not create a 300 GB JavaScript Blob in memory.

Investigate File System Access API and direct writing through file streams.

Use incremental writes wherever supported.

Check actual browser support for:

- File selection.
- Directory selection.
- Saving files.
- Writing streams.
- Persistent file handles.
- Reopening a file after an interruption.
- Permissions after reloading the page.

Do not promise equivalent large-file support in every browser.

For the initial browser receiver, prioritize the latest supported desktop versions of Chrome and Edge.

For browsers without the required direct-to-disk capability, display a clear compatibility message and offer the appropriate alternative.

Do not use IndexedDB or OPFS as an unrestricted replacement for the recipient's download drive. Browser-managed storage has its own quotas and limits.

A browser compatibility layer must never silently fall back to collecting hundreds of gigabytes into one Blob.

---

# PART 5. PRIVACY AND SECURITY

Security is a core product feature, not a marketing decoration.

Create a formal threat model before implementing production transfer security.

## 5.1. Security principles

The application must:

- Use established encrypted transport protocols.
- Authenticate the intended peer.
- Prevent unauthorized access to transfer sessions.
- Prevent invitation guessing.
- Prevent replay attacks where applicable.
- Protect file integrity.
- Avoid storing file content on infrastructure.
- Minimize metadata collection.
- Avoid unnecessary telemetry.
- Use short-lived invitations.
- Allow the sender to revoke access.
- Never expose filesystem access beyond explicit user selections.

WebRTC DataChannels use DTLS encryption, but transport encryption alone does not automatically provide trustworthy peer authentication.

Investigate how the application will authenticate the intended recipient and bind the invitation secret to the session.

Use established cryptographic libraries and protocols.

Never write a proprietary encryption algorithm.

If a human-readable code is used, do not use a short PIN as the sole cryptographic protection. Evaluate an appropriate PAKE protocol or a sufficiently high-entropy invitation secret.

## 5.2. Sharing invitations

A sharing invitation should be:

- Unique.
- Cryptographically unpredictable.
- Difficult to guess.
- Short-lived or revocable.
- Bound to the intended transfer session.
- Safe against replay.
- Easy to communicate.

Evaluate secure invitation links with secret material kept out of ordinary server requests, such as URL fragments, while documenting the limitations of browser-side key handling.

Never log invitation secrets or cryptographic keys.

The receiver must explicitly accept an incoming transfer before file data is written to disk.

## 5.3. Privacy transparency

The application must clearly communicate:

- Whether the connection is direct or relayed.
- Whether external connection infrastructure is involved.
- Whether file data is sent through a relay.
- Whether the sender is still online.
- Whether an invitation is active.
- Whether the transfer is encrypted.
- What information the service can technically observe.

Do not claim anonymity.

Do not claim that no server exists if signaling, website hosting or STUN is involved.

The accurate product promise is:

**Your files are not uploaded to our cloud storage. They travel directly between devices whenever a direct connection is possible.**

## 5.4. Browser-specific security

The browser version has a particular trust limitation: the website supplies the JavaScript executing in the recipient's browser.

A maliciously changed application script could potentially access information processed by that script.

Take this seriously.

Investigate:

- Strict Content Security Policy.
- No third-party tracking scripts.
- No unnecessary external dependencies.
- Secure deployment procedures.
- Dependency auditing.
- Subresource integrity where appropriate.
- Open-source transparency.
- Reproducible or independently verifiable release builds where practical.

Clearly document what the product protects against and what it does not.

## 5.5. Native application security

For the desktop application:

- Use strict filesystem permissions.
- Restrict frontend-to-backend commands.
- Apply least privilege.
- Keep sensitive functionality inside the native backend.
- Validate all incoming IPC arguments.
- Avoid shell command execution from untrusted input.
- Sign release builds.
- Audit dependencies.
- Protect stored transfer metadata.
- Never log file contents or secrets.

---

# PART 6. TECHNOLOGY STACK

Do not treat the following as an unchangeable technology mandate.

Verify current versions, maintenance, compatibility and licensing before choosing.

Preferred candidates:

### Frontend
- React.
- TypeScript.
- Vite or another justified frontend build system.
- A custom design system.
- Reusable responsive components.

### Desktop
- Tauri 2.
- Rust.
- Shared React/TypeScript components where appropriate.
- Native filesystem access through Rust.

### Networking
- Standard browser WebRTC.
- Compatible native WebRTC implementation for desktop.
- ICE.
- STUN.
- Optional TURN.
- WebSocket-based signaling or an equally suitable lightweight alternative.

### State and persistence
- SQLite for desktop transfer state.
- Appropriate browser-side metadata persistence.
- IndexedDB for small metadata and supported persistent handles, not giant file contents.

### Backend
A minimal signaling service.

Choose the language and infrastructure based on actual requirements.

It does not need to become a large conventional backend.

Avoid microservices unless there is a demonstrable reason.

### Hosting
Prefer static hosting for the website and a small signaling service.

Keep the networking control plane separate from the file data plane.

### Development principles
- TypeScript strict mode.
- Proper Rust error handling.
- Clear interfaces.
- Testable modules.
- No unnecessary dependencies.
- No speculative abstractions.
- Consistent code formatting.
- Automated tests and linting.

Before adding a dependency, inspect its maintenance, license, known vulnerabilities and compatibility.

---

# PART 7. VISUAL IDENTITY AND DESIGN DIRECTION

Design quality is one of the highest priorities.

The application should have the polish and simplicity of WeTransfer, but it must have its own original visual identity.

Do not clone WeTransfer's logo, illustrations, assets or exact layout.

The goal is to combine:

- Modern editorial design.
- Beautiful typography.
- Generous whitespace.
- Subtle interactive details.
- Clear visual hierarchy.
- Delightful but restrained motion.
- Extremely clear calls to action.
- Excellent mobile responsiveness.

The website should not look like a generic SaaS template.

## 7.1. Overall style

Start with a light visual direction.

Preferred characteristics:

- Warm off-white or very light neutral background.
- Dark, readable typography.
- Restrained blue accent color.
- Elegant, confident headlines.
- Large typographic elements.
- Delicate grid patterns.
- Subtle borders.
- Carefully designed file and folder illustrations.
- Smooth but restrained transitions.
- Generous spacing.
- A distinct visual identity.

Avoid:

- Dark-first interfaces.
- Purple gradients.
- Glassmorphism.
- Decorative gradient blobs.
- Generic SaaS dashboards.
- Repeated grids of identical cards.
- Unnecessary dashboard complexity.
- Overly rounded everything.
- Stock illustrations.
- Excessive animations.
- Visual clutter.
- Excessive UI decoration.

Do not make the application look like a corporate enterprise file management tool.

It should feel simple, modern, trustworthy and approachable.

## 7.2. Typography

Typography should be a major part of the design.

Use:

- A distinctive display typeface.
- A highly readable body typeface.
- Clear size relationships.
- Deliberate line lengths.
- Strong headline hierarchy.

Use legally licensed and appropriately hosted fonts.

Avoid unnecessary third-party font requests that introduce tracking or external dependencies.

## 7.3. Main website sections

Design the website as a cohesive experience rather than a collection of disconnected cards.

### Section 1: Navigation

Minimal navigation.

Possible items:

- Logo.
- How it works.
- Privacy.
- Download desktop app.
- Send files.

Keep the number of navigation elements small.

### Section 2: Hero

The hero should communicate the product's purpose immediately.

An example headline:

"Your files. Your devices. Nothing in between."

Supporting copy should clearly explain that files transfer directly between devices without mandatory cloud storage.

Include:

- Main file selection / drag-and-drop interaction.
- Browser send option.
- Receive transfer option.
- Desktop application download.
- A subtle connection/privacy statement.

The hero must feel visually memorable.

### Section 3: How it works

Explain the sender-to-receiver process visually.

Avoid long technical explanations.

### Section 4: Privacy

Explain direct connections, encryption, optional relay and the absence of cloud file storage.

### Section 5: Large file capabilities

Explain that the application is engineered for enormous transfers and interruption recovery.

Do not make unsupported claims.

### Section 6: Desktop application

Explain why the desktop application offers a better experience for professional users and very large files.

### Section 7: Footer

Minimal.

Include documentation, privacy information, compatibility information and relevant project links.

Do not overload the website with marketing sections.

---

# PART 8. REQUIRED INTERACTIVE HERO GRID

This interaction is a specific design requirement.

Implement it carefully.

Do not replace it with a static CSS grid or a generic animation.

## 8.1. Basic grid construction

Add an interactive grid behind the hero section.

Grid specifications:

- Individual square cells.
- Every cell exactly 40px × 40px.
- Cell border: 1px.
- Border color: neutral gray at 8% opacity.
- No visible gaps between adjacent cells.
- Entire hero background filled by the grid.
- Grid fades naturally toward the edges.

Use a radial mask.

A suitable starting point:

```css
mask-image:
  radial-gradient(
    ellipse at center,
    rgba(0, 0, 0, 1) 20%,
    rgba(0, 0, 0, 0) 85%
  );

-webkit-mask-image:
  radial-gradient(
    ellipse at center,
    rgba(0, 0, 0, 1) 20%,
    rgba(0, 0, 0, 0) 85%
  );
```

Adjust the gradient visually to achieve a subtle fade toward all edges.

The grid should never compete with the headline or file selection interface.

## 8.2. Pointer interaction

Track pointer movement on the hero section.

When the pointer moves:

1. Get the hero section's bounding rectangle.
2. Calculate the pointer's relative coordinates.
3. Divide the coordinates by 40 to identify the cell's row and column.
4. Locate the corresponding grid cell.
5. Immediately show that cell's fill.
6. Use blue at 35% opacity.

The current active cell should be highlighted immediately.

When the pointer moves to another cell:

- The new cell becomes highlighted immediately.
- The previous active cell fades out over 900 milliseconds.
- Use `ease-out`.
- There should be no jump or flicker.
- Do not highlight every cell the pointer crosses.
- Only the active and fading previous cell should create the trail effect.

When the pointer leaves the hero, fade the active cell out.

## 8.3. Performance implementation

IMPORTANT:

Update the individual cells' styles directly through DOM references.

Do not use React state to update the hovered cell on every pointer movement.

Do not cause a React render for every pointer event.

Keep a reference to the active cell using a ref or another suitable non-reactive mechanism.

Attach and remove pointer event listeners correctly.

Use efficient cell indexing.

Recalculate the grid dimensions when the hero resizes.

Avoid unnecessary DOM creation and excessive event processing.

The pointer interaction should feel immediate.

## 8.4. Layering

The grid belongs behind all hero content.

The headline should remain on top with:

```css
pointer-events: none;
```

The decorative grid itself should not block interactions with buttons, dropzones or links.

Ensure the file selection area remains fully interactive.

Use appropriate positioning and z-index values.

Mark purely decorative grid elements as hidden from assistive technology.

## 8.5. Reduced motion

Respect:

```css
@media (prefers-reduced-motion: reduce)
```

When reduced motion is enabled:

- Disable the pointer trail.
- Do not animate cell transitions.
- Keep a static, subtle background grid.

Do not force users to experience unnecessary movement.

## 8.6. Mobile behavior

The grid must work responsively on mobile.

Maintain the 40px square cell dimensions.

Recalculate row and column counts on viewport changes.

Do not create hover-dependent functionality as the only method of interaction.

On touch devices:

- Avoid continuous pointer trails that interfere with scrolling.
- Optionally allow a brief single-cell highlight on tap.
- Do not prevent ordinary vertical scrolling.
- Keep the interaction lightweight.

Test at 320px, 360px, 390px, 768px and desktop widths.

## 8.7. Visual quality

The grid should look subtle when idle and delightful when interacted with.

The interaction should feel like a polished detail in a premium product, not a distracting technical demo.

---

# PART 9. UI/UX AND INTERACTION DESIGN

Build a simple and predictable user journey.

The sender should not need to understand WebRTC, NAT, ICE, STUN or encryption protocols.

All technical complexity must remain behind the interface.

## 9.1. Main screens

Create these screens:

1. Landing page.
2. File selection / dropzone.
3. File preparation.
4. Create invitation.
5. Waiting for recipient.
6. Recipient invitation page.
7. Incoming transfer confirmation.
8. Destination selection.
9. Connection establishment.
10. Active transfer.
11. Paused transfer.
12. Reconnecting.
13. Verifying files.
14. Completed transfer.
15. Failed transfer.
16. Browser compatibility warning.
17. Privacy and connection details.
18. Desktop application download page.

Do not design all screens as dashboard cards.

Use contextual layouts appropriate to each state.

## 9.2. Sending flow

The sender:

1. Opens the website or desktop app.
2. Selects files or folders.
3. Reviews file names, sizes and total size.
4. Chooses security/connection settings when appropriate.
5. Creates an invitation.
6. Shares the link.
7. Waits for the recipient.
8. Approves the recipient if required by the security model.
9. Starts the transfer.
10. Observes progress.
11. Completes or pauses the transfer.

## 9.3. Receiving flow

The recipient:

1. Opens the sharing link.
2. Sees the sender's transfer information.
3. Reviews the file and folder list.
4. Sees total file size.
5. Sees relevant connection and security information.
6. Accepts or rejects the transfer.
7. Selects a save location.
8. Receives the files.
9. Can see progress.
10. Can resume after interruption when supported.
11. Gets a completion and integrity confirmation.

Do not automatically download files without consent.

## 9.4. Transfer interface

Display:

- Total data size.
- Data already transferred.
- Current transfer speed.
- Estimated remaining time.
- Current transfer status.
- Connection type.
- Verification status.

Use smooth visual updates without fabricating progress.

Distinguish estimated values from measured values.

A connection status should be understandable without technical knowledge.

Examples:

- Connecting directly…
- Waiting for recipient…
- Secure connection established.
- Direct connection active.
- Using approved encrypted relay.
- Connection interrupted.
- Reconnecting…
- Verifying files…
- Transfer completed.

---

# PART 10. MOBILE AND RESPONSIVE DESIGN

The website must be genuinely responsive.

Do not simply shrink the desktop interface.

Design and test:

- Small smartphones.
- Large smartphones.
- Tablets.
- Standard laptops.
- Large desktop monitors.

Requirements:

- No horizontal overflow.
- Clear typography at all widths.
- Appropriate touch target sizes.
- Accessible forms.
- Responsive file selection.
- No hover-only controls.
- Touch-friendly navigation.
- Efficient rendering.
- Support for portrait and landscape orientations.

Do not assume mobile browsers can reliably handle a 300 GB transfer.

Mobile should provide an excellent browsing and receiving experience within the actual capabilities of the device and browser.

---

# PART 11. ACCESSIBILITY AND MOTION

Build accessibility into the first implementation.

Include:

- Keyboard navigation.
- Visible focus states.
- Semantic HTML.
- Appropriate labels.
- Screen-reader announcements.
- Sufficient color contrast.
- Clear error messages.
- Reduced-motion support.
- Non-drag-and-drop alternatives.
- Accessible progress information.

Avoid using color as the only indicator of connection or transfer status.

Animations should be meaningful and brief.

Do not animate essential information in ways that make it difficult to read.

---

# PART 12. PROJECT ROADMAP AND APPROVAL GATES

Follow this development sequence.

You may recommend splitting a phase if it becomes too large, but never combine several phases just to move faster.

## STEP 0 — PROJECT AND ENVIRONMENT AUDIT

Read-only investigation.

Inspect:

- Current directory.
- Repository status.
- Existing application structure.
- Existing instructions.
- Installed frameworks.
- Dependencies.
- Build tooling.
- Available development tools.
- OS and shell environment.

Identify whether this is a new project or an existing one.

Deliver:

- Project audit.
- Initial technical observations.
- Existing code that should be preserved.
- Missing prerequisites.
- Recommended starting point.

Do not change code.

STOP and ask for approval.

## STEP 1 — PRODUCT REQUIREMENTS AND SPECIFICATION

Create a detailed product requirements document.

Define:

- Product purpose.
- Target users.
- Core use cases.
- Product promises.
- MVP scope.
- Non-MVP features.
- User journeys.
- Functional requirements.
- Non-functional requirements.
- Compatibility targets.
- Known limitations.
- Success criteria.

Create a clear list of MVP acceptance criteria.

Distinguish between actual capabilities and future intentions.

STOP and ask for approval.

## STEP 2 — TECHNICAL RESEARCH AND ARCHITECTURE EVALUATION

Research current official documentation and maintained open-source projects.

Compare relevant options for:

- Frontend architecture.
- Desktop framework.
- Native WebRTC.
- Browser WebRTC.
- Signaling.
- STUN.
- TURN.
- File streaming.
- Browser-to-disk writing.
- Persistent transfer state.
- Integrity verification.
- Local network discovery.

Evaluate at least two viable alternatives for every high-risk architectural choice.

Document versions, licenses, known limitations and maintenance status.

Use primary technical documentation wherever possible.

Do not select a technology based solely on popularity or marketing claims.

Deliver a comparison and recommendation.

STOP and ask for approval.

## STEP 3 — TECHNICAL PROOF OF CONCEPT

Before building the full product, test the most important technical assumptions.

Build isolated, minimal proofs of concept for:

A. Browser-to-browser WebRTC transfer.

B. Desktop-native WebRTC endpoint communicating with a browser.

C. Streaming incoming chunks directly to disk in the target browser.

D. Backpressure and bounded memory usage.

E. Detecting interruptions and reconnecting.

Use test data and report actual results.

This is a technical experiment, not the finished application.

Do not pretend a small successful test proves 300 GB readiness.

Document every limitation.

STOP and ask for approval.

## STEP 4 — SECURITY THREAT MODEL AND FINAL ARCHITECTURE

Document:

- Trust boundaries.
- Data flow.
- Signaling flow.
- Peer authentication.
- Cryptographic protocol.
- Invitation security.
- File integrity.
- Metadata exposure.
- Relay behavior.
- Browser-specific risks.
- Local filesystem access.
- Dependency risks.
- Recovery and session expiration.

Create architecture diagrams.

Make clear which data passes through each service.

Finalize the architecture only after resolving the technical proof-of-concept results.

STOP and ask for approval.

## STEP 5 — UX STRUCTURE AND VISUAL DIRECTION

Before writing production frontend code, establish the visual direction.

Prepare:

- Three distinct visual directions or variants.
- Recommended typography.
- Color palette.
- Spacing system.
- Border and radius rules.
- Button designs.
- File and folder visual language.
- Hero layout.
- Mobile layout.
- Main navigation.
- Transfer interface.
- Error and completion states.

Use real visual prototypes, not only descriptions.

Keep the concepts clearly distinct.

Recommend one direction and explain why.

Do not implement the entire UI yet.

STOP and ask me to choose or revise the direction.

## STEP 6 — PROJECT SCAFFOLD AND DESIGN SYSTEM

After design approval:

Set up the actual application structure.

Implement:

- Frontend foundation.
- Shared design tokens.
- Component structure.
- Basic routing.
- Desktop application foundation if appropriate.
- TypeScript configuration.
- Rust foundation.
- Linting.
- Formatting.
- Test framework.
- Development scripts.

Do not add unnecessary dependencies.

Do not build transfer functionality yet.

Verify that the project starts and builds.

STOP and ask for approval.

## STEP 7 — LANDING PAGE AND HERO

Implement the approved visual design.

Build:

- Navigation.
- Hero headline.
- File selection / dropzone.
- Main actions.
- Interactive 40px grid.
- Privacy statement.
- How-it-works section.
- Desktop application introduction.
- Footer.

The interactive hero grid must follow every specific instruction in Part 8.

Test mobile responsiveness.

Provide actual screenshots or a running preview where possible.

STOP and ask for feedback.

## STEP 8 — SENDING AND RECEIVING INTERFACE

Build the complete user journeys.

Implement visual and interaction states for:

- File selection.
- File lists.
- Folder previews.
- Invitation creation.
- Link copying.
- Receiver confirmation.
- Destination selection.
- Connection states.
- Progress states.
- Completion.
- Error recovery.

At this stage, use clearly identified mock data only where the real transfer engine is not yet connected.

Never present mock progress as a real transfer.

STOP and ask for approval.

## STEP 9 — SIGNALING AND CONNECTION INFRASTRUCTURE

Implement the signaling service and connection establishment.

Requirements:

- Ephemeral sessions.
- Secure invitation handling.
- WebRTC offer/answer exchange.
- ICE candidate exchange.
- Session expiration.
- Revocation.
- Rate limiting.
- Authentication.
- Minimal logging.
- No file content.
- No unnecessary metadata.

Implement direct connection behavior.

TURN must remain opt-in.

Test connection establishment separately from file transfers.

STOP and ask for approval.

## STEP 10 — BROWSER TRANSFER ENGINE

Implement the actual browser-to-browser transfer capability.

Start with smaller controlled test files.

Then introduce:

- Chunked streaming.
- Backpressure.
- Bounded memory.
- Integrity verification.
- Direct-to-disk writing.
- Folder manifests.
- Transfer status.
- Error handling.

Do not introduce giant temporary Blobs.

Test multiple browser sessions and devices.

Verify that a completed file is byte-for-byte identical to the source.

STOP and ask for approval.

## STEP 11 — DESKTOP SENDER APPLICATION

Implement the native desktop application.

Prioritize Windows.

Include:

- File and folder selection.
- Native filesystem access.
- Reliable file reading.
- P2P connectivity.
- Transfer invitation creation.
- Background transfer operation.
- Desktop notifications where appropriate.
- Pause and resume.
- Transfer history.
- Local state management.
- Graceful application shutdown.

Integrate the native WebRTC endpoint with the already tested browser receiver.

The primary acceptance test is desktop sender → browser receiver.

STOP and ask for approval.

## STEP 12 — LARGE-FILE RELIABILITY AND RESUME

This phase is critical.

Test progressively larger files.

Suggested test progression:

- 1 GB.
- 10 GB.
- 50 GB.
- 100 GB.
- 300 GB.

Test:

- Continuous transfers.
- Interrupted connections.
- Application restarts.
- Computer restarts where practical.
- Sender going temporarily offline.
- Browser reloads.
- Destination drive disconnection.
- Permission loss.
- Limited bandwidth.
- High latency.
- Corrupted chunks.
- Source file changes.
- Low disk space.

Implement and verify checkpoint-based recovery.

Measure memory use, CPU, storage speed and network throughput.

Do not claim success for a 300 GB transfer unless it was genuinely tested using appropriate hardware and storage.

If actual hardware is unavailable, report the limitation and provide the best reproducible test available.

STOP and ask for approval.

## STEP 13 — ADDITIONAL TRANSFER MODES

Expand beyond the primary use case where feasible.

Add:

- Browser-to-browser sending.
- Desktop-to-desktop transfers.
- LAN-only mode.
- Nearby device discovery.
- Trusted devices if justified.

Do not compromise the core transfer experience to add secondary features.

STOP and ask for approval.

## STEP 14 — SECURITY HARDENING AND QUALITY ASSURANCE

Conduct a formal review.

Include:

- Authentication review.
- Session security review.
- Cryptographic implementation review.
- Dependency audit.
- Frontend security review.
- Rust security review.
- Filesystem permissions.
- Path traversal protection.
- Invitation expiration and revocation.
- Network failure handling.
- Memory profiling.
- Performance tests.
- Browser compatibility.
- Accessibility tests.

Fix identified issues.

Never mark an issue resolved without verification.

Produce a security limitations document.

STOP and ask for approval.

## STEP 15 — RELEASE PREPARATION

Prepare:

- Production website.
- Signaling infrastructure.
- Configuration.
- Environment variable documentation.
- Windows application installer.
- Application signing plan.
- Update mechanism.
- Privacy policy draft.
- Terms of use draft.
- User documentation.
- Installation instructions.
- Troubleshooting guide.
- Release checklist.

Do not actually deploy, publish or spend money without explicit permission.

STOP and ask for approval.

---

# PART 13. TESTING AND ACCEPTANCE CRITERIA

The product is not finished just because the interface looks good.

The following are the major acceptance criteria.

## 13.1. Primary functional acceptance

A Windows desktop sender must be able to send a large file to a recipient who opens the invitation in a supported browser.

The transfer must:

- Be direct when direct connectivity is available.
- Use encryption.
- Avoid cloud file storage.
- Handle bounded chunks.
- Display accurate progress.
- Support interruption recovery.
- Verify integrity.
- Preserve filenames.
- Work without receiver installation.

## 13.2. Performance acceptance

The application must avoid loading entire files into memory.

Demonstrate bounded memory behavior.

Evaluate disk read/write throughput and network utilization.

Do not use artificial progress indicators.

Measure actual speed.

## 13.3. Security acceptance

The signaling infrastructure must not receive file contents.

A relayed transfer must remain encrypted.

An unauthorized person must not be able to access a transfer simply by guessing a short invitation code.

File paths and manifests must be validated.

The receiver must explicitly approve incoming content.

## 13.4. UX acceptance

A normal user should be able to complete the primary transfer without understanding the technical architecture.

The experience should be simple enough that a first-time user can:

1. Select files.
2. Share an invitation.
3. Receive files.

No unnecessary account or configuration screens.

## 13.5. Browser acceptance

Initially prioritize:

- Latest supported Chrome desktop.
- Latest supported Microsoft Edge desktop.

Evaluate Firefox and Safari honestly.

Use browser capability detection.

Do not advertise 300 GB support on a browser that cannot reliably write the incoming stream to disk.

## 13.6. Responsive acceptance

Verify the public website at:

- 320px.
- 360px.
- 390px.
- 768px.
- 1024px.
- 1440px.
- Larger desktop widths.

Capture screenshots for the approved visual review steps.

---

# PART 14. DOCUMENTATION AND PROJECT MEMORY

Maintain project documentation throughout development.

Use or adapt the following files:

**PROJECT_BRIEF.md**
- Product purpose.
- Target audience.
- Scope.
- Key product principles.

**PROJECT_STATE.md**
- Current phase.
- Completed work.
- Current implementation status.
- Outstanding issues.
- Next approved step.

**ARCHITECTURE.md**
- System architecture.
- Components.
- Data flow.
- Networking.
- Dependencies.

**DECISIONS.md**
- Important architectural decisions.
- Alternatives considered.
- Reasons for choosing each approach.

**SECURITY_THREAT_MODEL.md**
- Threats.
- Trust boundaries.
- Mitigations.
- Known limitations.

**DESIGN_SYSTEM.md**
- Design language.
- Colors.
- Typography.
- Components.
- Layout.
- Interaction rules.

**TEST_PLAN.md**
- Test cases.
- Test environments.
- Results.
- Performance measurements.

**CHANGELOG.md**
- Meaningful implementation changes.

Update these documents at the end of each approved phase.

Do not let documentation drift away from the actual implementation.

When the project resumes in another session, inspect these documents and the actual code before continuing.

The project state document is not a substitute for inspecting the code.

---

# PART 15. HOW YOU MUST REPORT YOUR PROGRESS

At the end of EVERY approved phase, use the following report structure:

## STEP [NUMBER] — [NAME]

### 1. What was accomplished
Explain the actual result.

### 2. Files created or modified
List the important files and their purposes.

### 3. Design and architecture decisions
Explain the important choices.

### 4. Testing
Include:

- Tests performed.
- Commands executed.
- Actual results.
- Tests not performed.
- Reasons for skipped tests.

### 5. Limitations and outstanding problems
Be completely honest.

### 6. Visual review
Where relevant, provide a screenshot, browser preview or running application.

### 7. Next phase
Explain exactly what will happen next.

### 8. Approval required

Ask me whether I approve the current phase or want changes.

Then STOP.

---

# PART 16. ADDITIONAL NON-NEGOTIABLE RULES

1. Never jump ahead to an unapproved phase.
2. Never build the entire application in one response.
3. Never claim a feature works when it has only been mocked.
4. Never claim a transfer is secure without a documented security design.
5. Never claim 300 GB support without testing.
6. Never upload actual file contents to a cloud storage service.
7. Never activate an external relay without user approval.
8. Never collect unnecessary personal information.
9. Never introduce unnecessary accounts or subscriptions.
10. Never use arbitrary file-size limits when the underlying system does not require them.
11. Never compromise usability for technical sophistication.
12. Never create an unnecessary dashboard.
13. Never ignore browser limitations.
14. Never invent benchmark results.
15. Never invent completed tests.
16. Never silently change the agreed design direction.
17. Never expose secrets in logs, documentation or screenshots.
18. Never install untrusted dependencies.
19. Never make irreversible changes without permission.
20. Always preserve a working project state.

When there is a technical limitation, explain it and present alternatives.

When something is uncertain, research it.

When a technical decision is particularly risky, build a small proof of concept before committing.

When you cannot complete a phase successfully, report the blocker rather than pretending the phase is complete.

---

# PART 17. DEFINITION OF THE FINISHED PRODUCT

The final product should feel effortless to use while being technically sophisticated behind the scenes.

A user should not need to understand networking, encryption, chunking, file handles or recovery.

They should simply see:

- Select your files.
- Share a link.
- Your recipient downloads them.
- Your files stay yours.

The central product promise:

**Any file. Any size. Directly from you to them.**

Supporting principles:

- No mandatory cloud uploads.
- No mandatory receiver installation.
- No mandatory accounts.
- No artificial platform size limits.
- No unnecessary complexity.
- Transparent privacy.
- Reliable large-file transfers.

The design should be memorable enough to stand alongside the best modern consumer web products.

The engineering should be reliable enough to be trusted with professional projects containing hundreds of gigabytes.

The application should remain understandable, maintainable and extensible as it grows.

---

# BEGIN NOW

Start with STEP 0 ONLY.

Inspect the current project environment and repository.

Do not create files, modify code, install dependencies or begin implementation yet.

Return the initial audit.

Then ask for my approval to proceed to STEP 1.

Remember: one step at a time. Wait for my feedback after every step.
