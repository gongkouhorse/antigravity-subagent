# Gemini CLI Setup Guide

Complete guide for setting up Gemini CLI for use with the subagent dispatch system.

## Installation

### 1. Install Node.js

Gemini CLI requires Node.js 22+. Using [nvm](https://github.com/nvm-sh/nvm) is recommended:

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.0/install.sh | bash
source ~/.bashrc
nvm install 22
nvm use 22
```

### 2. Install Gemini CLI

```bash
npm install -g @google/gemini-cli
```

### 3. Authenticate

Run `gemini` once to complete the OAuth flow:

```bash
gemini
# Follow the browser-based authentication prompt
```

### 4. Verify

```bash
gemini -p "Reply with: HELLO" -o json
# Should output JSON with the response
```

## Workspace Setup

### Why clean workspaces matter

Gemini CLI scans the working directory at startup (MemoryDiscovery). Launching from a
directory with many files injects 13-17x more tokens than a clean workspace, eating into
your quota and slowing responses.

### Create workspaces

```bash
# Free channel (Google OAuth)
mkdir -p ~/.gemini-cli/subagent_workspace

# Paid channel (API Key fallback)
mkdir -p ~/.gemini-cli/workspace-paid
```

### Register in projects.json

Gemini CLI crashes if the working directory isn't registered:

```bash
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
d['projects'][f'{home}/.gemini-cli/workspace-paid'] = 'workspace-paid'
with open(projects_file, 'w') as f:
    json.dump(d, f, indent=2)
print('Workspaces registered.')
"
```

## File Access Whitelist

`dispatch.sh` does not expose your whole home directory by default. To let the subagent read or edit real projects, whitelist only the directories it needs:

```bash
export GEMINI_SUBAGENT_INCLUDE_DIRS="$HOME/Ars_Magna:$HOME/notes"
```

Keep the whitelist narrow. Do not include `$HOME`, `~/.ssh`, cloud credential folders, or any directory that stores secrets.

If you need the subagent to run broader shell commands such as test runners, extend `skills/cli-subagent/policies/subagent_safety.toml` locally. The published policy only allows a narrow shell subset for metadata and read-only git inspection by default.

## Dual-Auth Configuration

### Free Channel (Default)

Uses Google OAuth (cached credentials from first-time `gemini` login). No configuration needed.

### Paid Channel (Fallback)

Uses [AI Studio](https://aistudio.google.com/) API key:

1. Get an API key from https://aistudio.google.com/apikey
2. Create `.env` in the paid workspace:

```bash
cat > ~/.gemini-cli/workspace-paid/.env << 'EOF'
GEMINI_API_KEY=your_api_key_here
EOF
chmod 600 ~/.gemini-cli/workspace-paid/.env
```

Never store `.env` files or Google Cloud service-account JSON keys inside the repository you plan to publish. `.gitignore` catches common names, but many service-account JSON files have arbitrary filenames.

### How fallback works

```
dispatch.sh:
  1. Try free channel (subagent_workspace/) with Google OAuth
  2. If CLI exits with error + 429/RESOURCE_EXHAUSTED in logs:
     → Retry on paid channel (workspace-paid/) with GEMINI_API_KEY
  3. Agent sees only DISPATCH_DONE or DISPATCH_FAILED
```

The environment variable `DISPATCH_AUTH` can override the behavior:
- `auto` (default) — try free, fallback to paid
- `free` — free only, no fallback
- `paid` — paid only, skip free

## GEMINI_CLI_HOME Isolation

If your IDE agent (VS Code Copilot, Cursor, etc.) also uses `~/.gemini/` for its config,
isolate Gemini CLI to prevent conflicts:

```bash
# Add to ~/.bashrc
export GEMINI_CLI_HOME="$HOME/.gemini-cli"
```

This gives Gemini CLI its own config directory (`~/.gemini-cli/.gemini/`) separate from
the IDE agent's `~/.gemini/`.

The dispatch script honors `GEMINI_CLI_HOME` if you set it. It does not invent a default for you.

## Troubleshooting

### "gemini CLI not found"

If running from a script or cron job, nvm's Node.js might not be in PATH:

```bash
# dispatch.sh handles this automatically by scanning:
# $HOME/.nvm/versions/node/v*/bin
# No manual action needed if using the dispatch script.

# For manual scripts, source nvm:
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
```

### 429 / Rate Limit

- **Wait 30-60 seconds** — capacity fluctuates
- **Use `DISPATCH_AUTH=paid`** — forces paid channel
- **Reduce concurrent calls** — max 2 gemini processes recommended

### Command hangs

Ensure stdin gets EOF. In scripts, always use pipe (`echo | gemini`) or `< /dev/null`.

### ProjectRegistry crash

Register all working directories in `~/.gemini/projects.json` (see above).
