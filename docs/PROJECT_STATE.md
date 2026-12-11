# Project state

Updated 2026-12-11. Check the code and files before trusting this.

**Current stage:** 11 (Windows app), built and reported; waiting for approval.

| Stage | Status |
|---|---|
| 0 Audit | Approved |
| 1 Requirements | Approved |
| 2 Research | Approved |
| 3 Proofs of concept | Approved |
| 4 Threat model and architecture | Approved |
| 5 UX and visual direction | Approved |
| 6 Scaffold and design system | Approved (Crossing) |
| 7 Landing page and hero | Approved |
| 8 Sending and receiving interface | Approved |
| 9 Signaling and connection | Approved |
| 9A Background agent research | Approved |
| 10 Browser transfer engine | Approved |
| 11 Windows app | Awaiting approval |
| All others | Not started |

**Implementation:** the website transfers files and folders between two browsers (installed Chrome and Edge, one computer): 4 GiB tested into the browser's private storage, 1 GiB into a real folder. The Windows app sends to a browser, keeps going with its window closed, and lists past transfers (debug build, one computer, native 1 GiB). A dropped connection, a quit or a restart ends the transfer. Commands: [../README.md](../README.md). Throwaway experiments in `poc/` (results in [../poc/README.md](../poc/README.md)).

**Next action:** the user reviews Stage 11. Not committed. Stage 12 (reconnect, recipient key, resume, "continue later") needs approval.

**Unchecked in the Windows app:** start at sign-in, that a notification appears, stay awake, drag and drop, the Windows file dialog, release build behaviour, another Windows account.

**New requirement (2026-12-11):** persistent background agent, [BACKGROUND_AGENT.md](BACKGROUND_AGENT.md). It conflicts with per-file browser resume. Step 9A before Stage 10 is approved.

**Open:** hosting not chosen; test hardware unconfirmed; nothing tested between two computers. See [TECH_RESEARCH.md](TECH_RESEARCH.md).

**Toolchain (checked 2026-12-11):** Rust 1.100.1 MSVC on `D:\rust` (a test program compiled and ran), Visual Studio Community 2022 with C++ x64 tools, Windows SDK 10.0.26100. CMake not installed. Free space before the Rust install: C: 30.9 GB, D: 54.4 GB. The project path contains a space.
