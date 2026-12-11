# Project state

Updated 2026-12-11. Check the code and files before trusting this.

**Current stage:** 9 (signaling and connection infrastructure), in progress.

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
| 9 Signaling and connection | In progress |
| All others | Not started |

**Implementation:** landing page, sending and receiving screens (sample data after the file list), information pages and a desktop window with the sending screens; no transfer code. Commands: [../README.md](../README.md). Throwaway experiments in `poc/` (results in [../poc/README.md](../poc/README.md)).

**Next action:** build Stage 9.

**Open:** test hardware unconfirmed. See [TECH_RESEARCH.md](TECH_RESEARCH.md).

**Toolchain (checked 2026-12-11):** Rust 1.100.1 MSVC on `D:\rust` (a test program compiled and ran), Visual Studio Community 2022 with C++ x64 tools, Windows SDK 10.0.26100. CMake not installed. Free space before the Rust install: C: 30.9 GB, D: 54.4 GB. The project path contains a space.
