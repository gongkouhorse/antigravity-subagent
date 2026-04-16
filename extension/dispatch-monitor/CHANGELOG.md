# Changelog

## [0.1.0] - 2026-04-16

### Initial Public Release
- First public release of Dispatch Monitor
- Renamed to "Dispatch Monitor" for public release
- Configuration prefix standardized to `dispatchMonitor.*`
- Commands standardized to `dispatchMonitor.*`
- Resource leak: `fs.watchFile` pollers now released when dispatch reaches terminal state (done/failed)
- Incomplete cleanup: session directory watcher errors now cascade-clean all child file pollers
- Real-time status bar monitor for subagent dispatches
- `BrainWatcher`: recursive filesystem monitoring of brain directory tree
  - `fs.watch` for directory-level events
  - `fs.watchFile` (polling @ 1s) for status file changes (WSL-safe)
  - Stale file filtering (>5 min)
- `StatusBarManager`: per-dispatch status bar items with:
  - Phase-aware codicons (spinning for active, check/error for terminal)
  - Colored backgrounds (warning for fallback, error for failure)
  - Rich markdown tooltips
  - Auto-hide on completion (configurable delay)
- Multi-dispatch support (each dispatch gets its own status bar item)
- Configuration: `dispatchMonitor.brainDir`, `dispatchMonitor.autoHideDelay`, `dispatchMonitor.enabled`
- Commands: `Show Active Dispatches`, `Open Status File`
- Click status bar item to open raw status file
