# Implementation Notes

This file preserves implementation details and lessons learned for maintainers.

## Critical Rules (enforced by dispatch.sh)

These rules are hardcoded in the dispatch script. The orchestrating agent doesn't
need to know them, but maintainers should understand why.

1. **Always specify model explicitly** (`-m <model>`) — Without `-m`, CLI uses
   `auto-gemini-3` routing which picks inferior models, adds 1.2-14x latency, and creates
   20+ API call loops. The `-m` flag bypasses the router (1 API call instead of 2).
   Default model is set in dispatch.sh and overridable via `GEMINI_SUBAGENT_MODEL` env var.
   **NEVER use `-m auto`** — auto cascades through multiple models, 535s vs 40s direct for same task.

2. **`-p` MUST be non-empty** — An empty prompt string (`-p ""`) causes `gemini` to exit 0
   with NO output (silent failure). The dispatch script uses a fixed non-empty string.

3. **Always pipe via stdin** — NEVER use interactive TUI mode. IDE agents' terminals can't
   control Ink-based TUI. The process hangs indefinitely. The dispatch script pipes via echo.

4. **`--include-directories`** — Allows the subagent to read files beyond the working directory.
   Without this, subagent is sandboxed and fails with `Path not in workspace` errors.
   **Must be placed AFTER all other flags** — as an array-type argument, it consumes subsequent
   positional arguments if placed before them.

5. **Always redirect output** — Without it, large output overflows terminal buffer.
   Dispatch script redirects JSONL to events file, stderr to debug log.

6. **Working directory must be a clean dir** — MemoryDiscovery scans working directory on startup.
   From home directory this injects ~13K extra tokens; from clean workspace ~1K.
   **17x token savings.** Pass file paths in task prompt using absolute paths.

7. **Max 2 concurrent `gemini` processes** — x2 parallelism is safe (0% errors).
   x3 has diminishing returns. x5 causes TLS socket contention (40% failure rate).

8. **`< /dev/null` for non-piped calls** — Required for standalone calls but not needed
   when using `echo | gemini` (pipe provides EOF after data).

## Working Directory Impact Data

| Working directory | Router tokens | Main tokens | Total overhead |
|-------------------|----:|----:|----:|
| Empty dir | 742 | 272 | **1,014** (baseline) |
| Home directory | 3,651 | 9,740 | **13,391** (13x) |
| Cluttered workspace | 5,886 | 11,975 | **17,861** (17.6x) |

## Environment Details

| Key | Value |
|-----|-------|
| CLI binary | `gemini` (global npm install via nvm) |
| Minimum version | v0.36.0+ |
| Auth | OAuth (Google Ultra subscription, cached credentials) |
| Default model | `gemini-3.1-pro-preview` (override via `GEMINI_SUBAGENT_MODEL`) |
| Config dir (CLI) | Configurable via `GEMINI_CLI_HOME` |
| Node.js | v22+ via nvm |

### GEMINI_CLI_HOME Isolation

Gemini CLI config can be isolated from IDE agent config via `GEMINI_CLI_HOME` env var:
- IDE agent config: `~/.gemini/` (unchanged)
- Gemini CLI config: `~/.gemini-cli/.gemini/` (or wherever `GEMINI_CLI_HOME` points)
- Subagent workspace: `~/.gemini-cli/subagent_workspace/`

Reason: IDE-level config files (like `GEMINI.md` rules) would be loaded by CLI subagents,
wasting ~1500 tokens of irrelevant rules per call.

### Platform Notes (Linux / WSL)

- **Keychain**: `libsecret` not available → FileKeychain fallback (harmless warning)
- **WSL**: Set `is_wsl_default = false` in bundle to force Linux `xdg-open` path
- **gemini in PATH**: nvm adds it to PATH via `.bashrc`; some launchers don't source `.bashrc`
  for non-interactive shells. dispatch.sh handles this with nvm auto-discovery.

## Anti-Patterns

1. **NEVER use interactive TUI mode** — hangs indefinitely
2. **NEVER write full prompt via write_to_file** — Background context and output protocol go
   through shell concatenation in dispatch.sh. Only the task part goes through write_to_file.
3. **NEVER run without output redirect** — large output overflows terminal
4. **NEVER modify files while subagent is analyzing** — subagent reads snapshots; modifying during run = stale data
5. **NEVER trust subagent output blindly** — Subagents can hallucinate. Review diffs, verify findings.
6. **NEVER use empty `-p ""` flag** — causes silent failure
7. **NEVER omit stdin EOF** — causes hang
8. **NEVER use `--no-sandbox` for file access** — `--sandbox` controls Docker isolation for shell, NOT filesystem. Use `--include-directories` instead.

## Known Pitfalls

1. **ProjectRegistry crash**: Gemini CLI crashes with fatal `TypeError` if CWD is not in
   `~/.gemini/projects.json`. All workspace dirs must be registered.

2. **Two config directories**: `~/.gemini/` (global, authoritative for auth) vs project-level config.
   Only the global one matters for auth.

3. **`.env` mutual exclusion**: `GOOGLE_GENAI_USE_VERTEXAI=true` and `GEMINI_API_KEY` must NOT
   coexist in the same `.env`. Each workspace should use one auth method.

4. **`command -v` lies in WSL**: finds Windows-side npm wrappers that exist but fail with
   exit 126 (Permission denied). Use `which` or test actual execution instead.

5. **nvm not in non-interactive PATH**: Scripts don't source `.bashrc`, so nvm's node/gemini
   aren't available. dispatch.sh auto-discovers via glob: `$HOME/.nvm/versions/node/v*/bin`.
