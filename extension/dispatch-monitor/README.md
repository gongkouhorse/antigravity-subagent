# Dispatch Monitor

> Real-time subagent dispatch monitor for VS Code.

Dispatch Monitor watches status files written by `dispatch.sh` and displays real-time progress in the VS Code status bar.

## Features

- **Real-time status bar** — see dispatch phase, tool count, and elapsed time at a glance
- **Phase-aware icons** — spinning animation during active work, check/error on completion
- **Multi-dispatch support** — each concurrent dispatch gets its own status bar item
- **Click to inspect** — click the status bar item to open the raw status file
- **Auto-hide** — completed dispatches fade away after a configurable delay
- **Fallback indicator** — visual cue when dispatch falls back to paid channel

### Status Bar States

| Phase | Display | Background |
|-------|---------|------------|
| connecting | `$(loading~spin) dispatch: connecting` | default |
| thinking | `$(sync~spin) dispatch: thinking \| 45s` | default |
| tool_executing | `$(tools~spin) dispatch: executing \| 3 tools \| 120s` | default |
| fallback | `$(sync~spin) dispatch: thinking \| 30s ⤳` | warning (yellow) |
| done | `$(check) dispatch: done \| 5 tools \| 180s` | default → auto-hide |
| failed | `$(error) dispatch: failed \| 2 tools \| 60s` | error (red) → auto-hide |

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `dispatchMonitor.brainDir` | `~/.gemini/antigravity/brain` | Path to brain directory |
| `dispatchMonitor.autoHideDelay` | `3000` | Delay (ms) before hiding completed dispatches |
| `dispatchMonitor.enabled` | `true` | Enable/disable the monitor |

## Architecture

```
~/.gemini/antigravity/brain/
  <conversation-id>/
    subagent_status.txt          ← written by dispatch.sh watchdog every 3s
    subagent_status_research.txt ← task-named variant

Status file format (KEY=VALUE):
  STATUS=running
  CHANNEL=free
  PHASE=thinking
  TOOL_CALLS=3
  LAST_EVENT=tool_use (read_file)
  LAST_EVENT_TIME=2026-04-15T10:30:00+08:00
  ELAPSED=45s
```

The extension watches the brain directory tree, detects status file changes via polling (1s interval), parses the KEY=VALUE content, and updates the corresponding status bar item.

## Build & Install

```bash
npm install
npm run compile   # or: npm run watch for development

# Package as VSIX
npx -y @vscode/vsce package --allow-missing-repository

# Install
code --install-extension dispatch-monitor-*.vsix
```

Press F5 in VS Code to launch the Extension Development Host for development.

## License

MIT
