# Error Handling Reference

Consult this file when a dispatch fails or produces unexpected output.

## 429 MODEL_CAPACITY_EXHAUSTED

Gemini CLI retries automatically (up to 4 attempts with backoff). If it still fails:
1. **Retry once** — capacity fluctuates
2. **Wait and retry** — wait 30-60s before retrying
3. **Report to user** — "Model capacity exhausted" and ask whether to wait or abort

**Root causes**:
- MemoryDiscovery token overhead: launching from home directory injects ~13K extra tokens
  per call vs ~1K from clean workspace. Each wasted token counts toward quota.
- Rapid successive calls (3+ within seconds) can trigger rate limits.
- IDE agent + CLI may share the same account quota pool (concurrent pressure).

## Exit Codes

| Code | Meaning | Action |
|------|---------|--------|
| 0 | Success (even if retries happened) | Parse output |
| 0 + empty stdout | stdin pipe blocked then EOF | Add `< /dev/null` to command |
| 1 + "Loaded cached credentials" | Model error | Check stderr for details |
| 1 without credentials | Auth expired | User must re-auth |
| 42 | Input error (invalid prompt or arguments) | Fix prompt/flags |
| 53 | Turn limit exceeded | Break task into smaller pieces |
| 124 | `timeout` killed the process (SIGTERM) | Task too slow or process hung |
| 137 | `timeout -k` killed the process (SIGKILL) | Process didn't respond to SIGTERM |

## Stderr Mixed with Stdout

When using `2>&1`, expect these stderr lines before output:
1. `Keychain initialization encountered an error: libsecret-1.so.0: ...`
2. `Using FileKeychain fallback for secure storage.`
3. `Loaded cached credentials.`
4. `[ERROR] [IDEClient] Failed to connect to IDE companion extension.` (ignorable)
5. `Attempt N failed with status 429. Retrying...` (retry messages, if any)
6. `[LocalAgentExecutor] Skipping subagent tool '...' for agent 'generalist' to prevent recursion.` (ignorable)

JSON output starts with `{` — scan forward to find that line to begin parsing.

## Common Result Parsing Issues

| Symptom | Cause | Fix |
|---------|-------|-----|
| `response` is not valid JSON | Subagent wrapped it in markdown fences | Extract with regex `\{[\s\S]*\}` |
| `response` is empty string | 429 or model error | Check `totalErrors`, retry |
| Structure doesn't match schema | Subagent didn't follow instructions | Parse leniently, don't assume fields exist |
| Results incomplete | Some file reads failed | Check which files failed, supplement |

## Command Hangs — Root Cause

**#1 cause of "command stuck"**: missing `< /dev/null` in `-o json` mode.

When gemini runs inside a bash script, stdin is inherited as a pipe from the parent
process. The `-p` flag docs say: *"Appended to input on stdin (if any)."* — gemini
tries to read stdin first, and if the pipe never sends EOF, it blocks forever.

| Scenario | stdin state | Result |
|----------|------------|--------|
| Inline terminal execution | tty (isTTY=true) | ✅ Works — CLI skips stdin read |
| Script without stdin redirect | pipe (open, no EOF) | ❌ **Hangs forever** |
| Script with `< /dev/null` | immediate EOF | ✅ Works |
| Script with `echo \| gemini` | pipe with EOF after data | ✅ Works |

**Fix**: Always add `< /dev/null` to all gemini calls in scripts, OR use pipe
(`echo "prompt" | gemini`) which provides EOF after data. The dispatch script uses the pipe approach.
