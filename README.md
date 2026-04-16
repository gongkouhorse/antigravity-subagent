# Antigravity Subagent

> A production-ready subagent dispatch system for [Antigravity](https://antigravity.google/) users — powered by [Gemini CLI](https://github.com/google-gemini/gemini-cli), with watchdog monitoring, dual-auth fallback, and real-time VS Code status bar integration.

## Why This Exists

### The Problem: Context is Non-Renewable

Antigravity does not natively support subagents. But for any serious workflow, subagent capability is essential.

Your main agent has a finite context window (~200K tokens). Every file read, every search result, every diagnostic output **permanently occupies** that context. Once it bloats past a threshold, the agent starts missing details, making errors, and eventually forces a session handoff — losing everything.

Research, code analysis, log diagnosis, codebase exploration — these are **high-volume, low-value** tasks from a context perspective. They generate thousands of lines of intermediate output, but the main agent only needs a 50-line summary. Without subagents, the main agent wastes its most precious resource (attention) on grunt work.

**Real data from post-mortems:** sessions without subagent dispatch averaged 2000+ lines of context consumption for analysis tasks. Sessions with dispatch achieved the same outcomes in ~200 lines — a **10x reduction**.

### Why Gemini CLI?

If you're already using Antigravity, [Gemini CLI](https://github.com/google-gemini/gemini-cli) is a practical companion tool: no extra orchestration service, just a local CLI plus the Node.js and `jq` dependencies listed below.

Gemini CLI runs headless via `--yolo` mode (auto-approve all tool calls) with a `--policy` file for safety guardrails, making it ideal for unattended subagent execution.

### Why a Paid Fallback Channel?

Google Pro subscribers get **$10/month** in Google AI Studio credits. Ultra subscribers get **$100/month**. These credits would otherwise go unused.

The dispatch system uses the free OAuth channel by default. If it hits a rate limit (429), it automatically falls back to the AI Studio API key — spending credits you already have. This makes dispatches more reliable during high-usage periods, at no real extra cost.

**Paid fallback is entirely optional.** If you don't configure it, the system simply uses the free channel only. See [Free-Only Configuration](#free-only-no-paid-fallback) below.

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Orchestrator (AI Agent)               │
│  1. Write task → subagent_task.txt                      │
│  2. Run dispatch.sh                                     │
│  3. command_status(Wait=300) loop                       │
│  4. Read subagent_result.md                             │
└──────────────┬──────────────────────────────────────────┘
               │
               ▼
┌─────────────────────────────────────────────────────────┐
│                    dispatch.sh                           │
│  ┌─────────────┐   ┌───────────┐   ┌────────────────┐  │
│  │ Prompt       │   │ Watchdog  │   │ Result         │  │
│  │ Assembly     │──▶│ Monitor   │──▶│ Extraction     │  │
│  │              │   │ (bg proc) │   │                │  │
│  └─────────────┘   └───────────┘   └────────────────┘  │
│         │                │                              │
│         ▼                ▼                              │
│  ┌─────────────┐   ┌───────────┐                       │
│  │ Gemini CLI  │   │ Status    │──▶ status.txt         │
│  │ stream-json │   │ Writer    │                       │
│  └─────────────┘   └───────────┘                       │
│                                                        │
│  Dual Auth: Free (OAuth) ──429──▶ Paid (API Key)       │
└─────────────────────────────────────────────────────────┘
               │
               ▼
┌─────────────────────────────────────────────────────────┐
│           Dispatch Monitor (VS Code Extension)          │
│  Watches status.txt files → status bar item             │
│  Phase icons │ Tool count │ Elapsed │ Fallback ⤳       │
└─────────────────────────────────────────────────────────┘
```

## Components

| Component | Path | Description |
|-----------|------|-------------|
| **CLI Subagent Skill** | `skills/cli-subagent/` | Dispatch protocol, safety policies, reference docs |
| **dispatch.sh** | `skills/cli-subagent/scripts/dispatch.sh` | ~360-line bash script: watchdog + dual-auth + result extraction |
| **Safety Policy** | `skills/cli-subagent/policies/subagent_safety.toml` | TOML deny/allow rules for `--policy` flag |
| **Dispatch Monitor** | `extension/dispatch-monitor/` | VS Code extension for real-time status bar |

## Quick Start

### Prerequisites

- [Gemini CLI](https://github.com/google-gemini/gemini-cli) installed and authenticated
- Node.js 22+ (via nvm recommended)
- `jq` installed (`sudo apt install jq` on Ubuntu)

### 1. Install Gemini CLI

```bash
npm install -g @google/gemini-cli
# Complete first-time authentication:
gemini
```

### 2. Set Up Workspaces

Gemini CLI performs "MemoryDiscovery" — it scans the working directory at startup and injects file context into every call. Launching from your home directory adds **13K+ extra tokens** per call. A clean, empty workspace reduces this to ~1K — a **13x savings** on every dispatch.

We also isolate the CLI's config directory from Antigravity's:

> **Why `~/.gemini-cli` instead of `~/.gemini`?**
>
> Both Antigravity and Gemini CLI look for a `GEMINI.md` file in `~/.gemini/` — Antigravity loads it as global agent rules, and Gemini CLI loads it as user-level context. If they share the directory, the subagent inherits ~1500 tokens of Antigravity's operational rules on every call, wasting quota and potentially interfering with subagent behavior. Setting `GEMINI_CLI_HOME` to a separate path prevents this cross-contamination.

```bash
# Set up isolated CLI home (add to ~/.bashrc for persistence)
export GEMINI_CLI_HOME="$HOME/.gemini-cli"

# Create clean workspace directories
mkdir -p ~/.gemini-cli/subagent_workspace

# Register workspace in Gemini CLI's project registry
# (Gemini CLI crashes if the CWD is not registered)
python3 -c "
import json, os, pathlib
projects_file = os.path.expanduser('~/.gemini/projects.json')
try:
    with open(projects_file) as f:
        d = json.load(f)
except (FileNotFoundError, json.JSONDecodeError):
    d = {}
d.setdefault('projects', {})
home = str(pathlib.Path.home())
d['projects'][f'{home}/.gemini-cli/subagent_workspace'] = 'subagent_workspace'
with open(projects_file, 'w') as f:
    json.dump(d, f, indent=2)
print('Workspace registered.')
"
```

### 3. Whitelist Project Directories

`dispatch.sh` now defaults to **no extra file-access whitelist**. Without configuration, the subagent can still run inside its isolated workspaces, but `read_file` / `write_file` / `replace` will not reach your actual projects.

Whitelist only the minimum directories the subagent needs:

```bash
# Example: one repo + one notes directory
export GEMINI_SUBAGENT_INCLUDE_DIRS="$HOME/Ars_Magna:$HOME/notes"
```

Keep this list narrow. Do **not** point it at `$HOME`, `~/.ssh`, cloud credential directories, password stores, or any folder that contains tokens or API keys.

If you need broader shell execution such as test runners, extend `skills/cli-subagent/policies/subagent_safety.toml` locally after reviewing the risk. The published default policy is intentionally conservative.

### 4. Choose Your Auth Mode

#### Free-Only (No Paid Fallback)

If you don't want to configure a paid channel, set this environment variable (or pass it per-call):

```bash
export DISPATCH_AUTH=free
```

That's it. The dispatch script will use Google OAuth only and never attempt a paid fallback.

#### With Paid Fallback (Recommended)

To enable automatic fallback when the free channel hits rate limits:

```bash
# Create paid workspace
mkdir -p ~/.gemini-cli/workspace-paid

# Register it
python3 -c "
import json, os, pathlib
projects_file = os.path.expanduser('~/.gemini/projects.json')
with open(projects_file) as f:
    d = json.load(f)
home = str(pathlib.Path.home())
d['projects'][f'{home}/.gemini-cli/workspace-paid'] = 'workspace-paid'
with open(projects_file, 'w') as f:
    json.dump(d, f, indent=2)
"

# Add your AI Studio API key
# Get one at: https://aistudio.google.com/apikey
cat > ~/.gemini-cli/workspace-paid/.env << 'EOF'
GEMINI_API_KEY=your_api_key_here
EOF
chmod 600 ~/.gemini-cli/workspace-paid/.env
```

Never put `.env` files or Google Cloud service-account JSON keys inside this repository. `.gitignore` blocks common secret filenames, but service-account JSON files often have arbitrary names, so review tracked `.json` files manually before publishing.

### 5. Configure Model

The dispatch script defaults to `gemini-3.1-pro-preview`, which is the currently recommended model for subagent tasks (best balance of quality, speed, and tool-use reliability).

To use a different model, set the environment variable:

```bash
# Add to ~/.bashrc for persistence
export GEMINI_SUBAGENT_MODEL="gemini-3.1-pro-preview"
```

> **Note:** Always specify a model explicitly. Using `auto` routing adds 1.2–14x latency and may select inferior models. See [implementation notes](skills/cli-subagent/references/implementation_notes.md) for details.

### 6. Test

```bash
# Create a test session directory
SESSION_DIR=$(mktemp -d)

# Write a test task
cat > "$SESSION_DIR/subagent_task.txt" << 'EOF'
You are a diagnostic subagent. List all tools you have access to.
EOF

# Run dispatch
bash skills/cli-subagent/scripts/dispatch.sh "$SESSION_DIR" "test"

# Check result
cat "$SESSION_DIR/subagent_result_test.md"
```

### 7. Install VS Code Extension (Optional)

```bash
cd extension/dispatch-monitor
npm install && npm run compile
npx -y @vscode/vsce package --allow-missing-repository
code --install-extension dispatch-monitor-*.vsix
```

## Dispatch Protocol

### For AI Agents (Orchestrators)

The skill file (`skills/cli-subagent/SKILL.md`) contains the complete dispatch protocol. Key steps:

1. **Write task** to `$SESSION_DIR/subagent_task.txt`
2. **Append context** (optional) to `$SESSION_DIR/dispatch_context.md`
3. **Run** `bash dispatch.sh "$SESSION_DIR" "taskname"`
4. **Wait** via `command_status(Wait=300)` until `DISPATCH_DONE` or `DISPATCH_FAILED`
5. **Read** `$SESSION_DIR/subagent_result_taskname.md`

### Output Protocol

Subagents follow a structured Markdown output format:

```markdown
## Summary
1-3 sentence conclusion.

## Confidence
high|medium|low

## Findings
- Finding 1 with specifics
- Finding 2 with specifics

## Actions Taken
- Read file X
- Ran command Y

## Modifications
(Only if files were modified — unified diff format)
```

## Safety Policy

The published `subagent_safety.toml` policy is intentionally conservative:

| Allowed by default | Notes |
|--------------------|-------|
| `read_file` / `write_file` / `replace` | Limited to directories you pass via `GEMINI_SUBAGENT_INCLUDE_DIRS` |
| Limited shell metadata + git inspection | `pwd`, `which`, `git diff`, `git show`, `git log`, etc. |
| `google_web_search`, `web_fetch` | Enabled for research tasks |

| Denied by default | Why |
|-------------------|-----|
| Destructive shell ops (`rm -r`, `unlink`, `dd`, `mkfs`, `git reset --hard`) | Prevent data loss |
| Privilege / ownership changes (`sudo`, `chmod`, `chown`) | No privilege escalation |
| Arbitrary shell execution outside the allowlist | Prevent silent overreach in `--yolo` mode |
| Package installs and remote-script piping | Avoid supply-chain and environment mutation |

If you want the subagent to touch real code, you must configure `GEMINI_SUBAGENT_INCLUDE_DIRS`. If you want it to run tests or other broader shell commands, extend the policy locally instead of expanding the default release policy.

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `DISPATCH_AUTH` | `auto` | Auth mode: `free` (no fallback), `paid` (paid only), or `auto` (try free, fallback to paid) |
| `GEMINI_CLI_HOME` | unset | Optional Gemini CLI config directory override (recommended: `~/.gemini-cli` to isolate from Antigravity's `~/.gemini`) |
| `GEMINI_SUBAGENT_MODEL` | `gemini-3.1-pro-preview` | Model to use for subagent calls |
| `GEMINI_SUBAGENT_WORK_FREE` | `~/.gemini-cli/subagent_workspace` | Free channel workspace path |
| `GEMINI_SUBAGENT_WORK_PAID` | `~/.gemini-cli/workspace-paid` | Paid channel workspace path |
| `GEMINI_SUBAGENT_INCLUDE_DIRS` | unset | Colon-separated directory whitelist for file tools |

### dispatch.sh Timeouts

| Parameter | Default | Description |
|-----------|---------|-------------|
| `CONNECT_TIMEOUT` | 60s | Max time to establish connection (before init event) |
| `POLL_INTERVAL` | 3s | Watchdog status check interval |

After connection, there is **no time-based timeout** — model thinking can legitimately take 260s+. Fallback triggers only on CLI exit + rate-limit detection.

## Known Pitfalls

See `skills/cli-subagent/references/error_handling.md` for the complete list. Key ones:

1. **Working directory matters** — launching from home injects 13K+ extra tokens. Always use clean workspace.
2. **ProjectRegistry crash** — unregistered CWD causes fatal `TypeError`. Register all workspace dirs.
3. **WSL `command -v` lies** — finds Windows-side binaries that fail with exit 126. Use `which` or test execution.
4. **No `< /dev/null` needed with pipe** — `echo | gemini` provides EOF. But standalone calls need it.

## License

MIT — see [LICENSE](LICENSE).
