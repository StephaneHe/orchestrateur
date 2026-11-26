---
bump: patch
---
### Fixed
- (server) Lane integration that found the main checkout modified ran its whole release check again at each attempt (~35 min, holding the project's suite lock, so the main checkout's own verification waited behind it: endless loop, three checks in a row on 2026-11-26). It now waits for the main checkout to be clean on the task's files BEFORE the release check (`waitMainClean`, `mainBlockingFiles` in `scripts/lanes.mjs`), without running tests or holding the lock; the integration branch moving meanwhile means a new merge; timeout = pause `main-dirty`, check never started. A green release check is kept and reused while the release tree and the check command are the same (`memoizedReleaseCheck`); a red one never. Test: `_test_lane_release_check_wait.mjs`.
