# Changelog

All notable changes to Piku are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Piku adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-17

Precision session-level application tracking, interactive 24-hour circular activity timeline, and application drill-down.

### Added
- **Session-level SQLite persistence (`PRAGMA user_version = 2`):** Added `usage_sessions` (`started_at_ms`, `ended_at_ms`, `duration_ms`, `last_seen_at_ms`, `created_at_ms` in UTC epoch milliseconds) with indexes on start, end, and `(app_id, started_at_ms)` while preserving all existing `usage_hourly` data and rolling backups.
- **Atomic session + hourly tracking & crash recovery:** `TrackerCore` and `Database::flush_usage_and_sessions` now commit `usage_hourly` additions, idle-tail deductions, and `usage_sessions` updates/trims in one atomic transaction—handling app switching, multi-window merging, idle-tail session trimming/deletion, lock/unlock, sleep/hibernate jumps, midnight crossings, and startup finalization of orphaned open sessions.
- **Interactive 24-hour activity clock (`ActivityClock24h`):** Added a circular 24-hour clock (`12 AM` top, `6 AM` right, `12 PM` bottom, `6 PM` left) in the Day view of the Activity Journal with pastel application arcs, smooth outward-positioned hover tooltips showing exact hovered time + session range + duration, cursor ring marker, and click-to-select session inspection.
- **Application-level drill-down:** Clicking any application in **Today** or **Activity Journal (Day)** filters the 24-hour clock to that application and lists its individual chronological sessions (`start – end · duration`), with one-click return to the all-applications view.
- **Honest historical data handling:** Pre-v0.3 dates with only `usage_hourly` records render as clearly labeled `Hourly summary` blocks without fabricating exact session start/end timestamps.

### Changed
- **Windows packaging:** Per-user Windows x64 NSIS installer updated to `Piku_0.3.0_x64-setup.exe`.

## [0.2.0] - 2026-11-25

Production hand-illustrated Piku character library, expanded desktop animation states, and startup defaults.

### Added
- **Hand-illustrated production sprite library (`24` animations / `144` frames):** Replaced the initial v0.1.0 programmatic placeholder sprites with 24 aligned `256×256` RGBA hand-illustrated animations:
  - **Core (`6`):** `idle`, `blink` (upgraded from 4 to 6 frames), `wave`, `happy`, `sleep`, and `click` (`click_reaction`).
  - **Expressions (`6`):** `excited`, `content`, `blush`, `curious`, `thinking`, `surprised`.
  - **Desktop & activity states (`6`):** `focused`, `yawn`, `drag`, `working`, `break`, `late_night`.
  - **Ambient moments (`6`):** `celebration`, `snack`, `tea`, `cloud`, `stretch`, `peek`.
- **Phased animation lifecycles, persistent bubbles, silent periodic loops, 2-minute idle sleep, & automatic late-night mode:** Added declarative per-animation lifecycles (`src/animation/lifecycles.ts`) with strict priority (`direct > system > explicit > bubble > periodic > idle`), steady static `drag_03` hold (restoring the currently valid state on release), 2-minute inactivity `yawn → sleep` (`F5–F6` breathing loop with `F4–F1` wake exit), persistent `40–60 min` speech-bubble moments that loop until mouse acknowledgement or `30 min` auto-vanish, silent `20–30 min` periodic loops (`3 min` or until mouse interaction, no bubble), and automatic local-time `late_night` (`22:00–05:00`) in the Rust tracker (`Paused > IdleSleep > LateNight > Active`).
- **Static UI-state illustrations:** Integrated transparent `empty_state.png` and `error.png` illustrations into the existing Today and History empty/error cards.
- **Asset library & legacy archive:** Organized the complete 156-element processed library (`art-source/processed/`), extraction/validation scripts (`scripts/assets/`), and a lossless `legacy-v1` archive (`art-source/archive/legacy-v1/`) preserving the v0.1.0 placeholder pack and reference sheet.

### Changed
- **Launch on startup default:** Enabled `launch_on_startup` by default on fresh installations (`AppSettings::default().launch_on_startup = true`), while preserving explicit user preferences on upgrades from v0.1.0 (`PRAGMA user_version = 1` unchanged).
- **On-demand sprite loading:** `PetWindow` preloads the 9 core interactive/lifecycle states (`54` frames) at startup and lazily decodes the 15 ambient/expression states on first use; History and Preferences views continue loading `0` animated sprites and `0` timers.
- **Dynamic grounding shadows:** Calibrated `PetCanvas` dynamic grounding shadows to the airborne, wide, and edge-peeking frames of the 24 production animations.
- **App, installer, shortcut & tray icons + README visuals:** Replaced the v0.1.0 placeholder icons (`src-tauri/icons/*`, `assets/logo/*`), demo GIF (`assets/demo/piku-demo.gif`), and README screenshots (`desktop-pet.png`, `greeting.png`, `today.png`, `preferences.png`) with the hand-illustrated v0.2.0 character (old v0.1.0 branding losslessly archived under `art-source/archive/legacy-v1/other/branding-v0.1.0/`).
- **Windows packaging:** Per-user Windows x64 NSIS installer updated to `Piku_0.2.0_x64-setup.exe`.

### Fixed
- **Mid-yawn wake transition:** Fixed an FSM edge case in `AnimationController` where waking up (`active`) while `yawn` was mid-clip could transition into `sleep` via manifest `next` instead of returning to the authoritative `idle` base state.

## [0.1.0] - 2026-11-24

First public controlled beta release for Windows x64.

### Added
- **Desktop companion:** Transparent, non-activating Windows desktop-layer pet (`pet` window) with 6 sprite animation states (`idle`, `blink`, `sleep`, `wave`, `happy`, `click`), drag-and-persist positioning, customizable pet size (Small / Normal / Large), and optional speech bubbles.
- **Screen-time tracking:** 1 Hz Win32 foreground application tracker with UWP child-process resolution, PE friendly display names, cached native app icons, Windows shell/desktop/taskbar exclusions, screen-lock detection, and live 300-second idle-tail rollback across flush, hour, and midnight boundaries.
- **Journal UI:** On-demand Greeting popup, Today summary with expandable application list, Day (24-hour rhythm) / Week / Month heatmap History views, and Preferences panel.
- **System tray & startup:** Native Windows tray menu (Hide/Show Piku, Pause/Resume Tracking, Preferences, Quit Piku), single-instance Windows named mutex, and per-user `HKCU\...\Run\Piku` startup reconciliation.
- **Local persistence & recovery:** Local SQLite database in WAL mode (`%LOCALAPPDATA%\com.piku.desktop\piku.db`), serialized transactional flushes, shutdown `wal_checkpoint(TRUNCATE)`, validated rolling local `VACUUM INTO` backups (up to 2 snapshots), conservative corruption quarantine, and schema version guarding (`PRAGMA user_version = 1`).
- **Panel optimization:** Conditional sprite loading (0 sprites and 0 animation timers in direct History/Preferences; 22 frames in Greeting/Today) and automatic animation suspension in non-visual views.
- **Windows packaging:** Per-user Windows x64 NSIS installer (`Piku_0.1.0_x64-setup.exe`) preserving user data on uninstall and cleaning up the startup Registry entry.

### Known Limitations (Controlled Beta)
- Unsigned Windows installer and executable (Windows Defender SmartScreen warning expected on downloaded copies).
- Validated on Windows 11 x64 single-monitor hardware; physical multi-monitor hardware, fresh-machine installs, true version upgrades, and 2-hour unattended soak runs have not yet been executed.
- Rolling local backups refresh on clean shutdown (not yet on an in-session daily schedule while continuously open across multiple days).
