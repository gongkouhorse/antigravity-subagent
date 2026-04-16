---
name: cli-subagent
description: >-
  Offloads tasks to an isolated Gemini CLI subagent to protect your context window.
  Read this skill BEFORE you start any of these task types: research or investigation,
  codebase analysis or code review, documentation generation, batch file operations,
  test execution and analysis, comparison or evaluation, troubleshooting or diagnostics,
  or any self-contained task whose intermediate output would bloat your context.
  Provides dispatch protocol, prompt templates, error handling, and fallback logic.
---

# CLI Subagent — Dispatch-First Protocol

## Why dispatch matters

You have less than 200K effective context. Every file read, every search result
permanently occupies it. Subagent processes intermediate noise in isolated context;
you receive only the distilled summary (~50 lines vs ~2000 lines without dispatch).

## Should I dispatch?

All four must be true to skip dispatch:
1. User gave a complete operation target (specific filename, command, or pure knowledge)
2. No files to read beyond current context
3. No discovery or exploration needed
4. Any inherited diagnosis is verified by data or user confirmation

Also exempt (regardless of above):
5. **Writing/authoring tasks** — production code, documentation, notes, config files.
   The main agent has richer conversational context and higher output quality.
   Subagent output typically requires full rewrite, negating any context savings.

## Subagent capabilities

Verified tool set (with --yolo): read_file, write_file, replace (edit),
list_directory, grep_search, glob, run_shell_command, google_web_search, web_fetch,
codebase_investigator, generalist, cli_help, save_memory, activate_skill, plan_mode.

**Security model**: `--yolo` + policy allowlist/deny. Yolo auto-approves allowed tools
without hanging in headless mode, but the policy keeps shell access on a curated
read-oriented allowlist and denies everything else by default. Policy file:
`policies/subagent_safety.toml`.

**File access**: `read_file`/`write_file` limited to configured directories
(via --include-directories). `GEMINI_SUBAGENT_INCLUDE_DIRS` is empty by default, so users
must whitelist project paths explicitly. Broader shell/file access now requires a local
policy extension; the published default keeps shell access narrow on purpose.

## After dispatch

- **Wait**: pure analysis/research — just wait for result
- **Parallel**: you need code understanding — read files but don't modify until result back
- **Self + supplement**: task needs conversation context — do it yourself, subagent is second opinion

All modifications happen AFTER subagent result is collected.

## Circuit breakers

Hard stops — when triggered, dispatch immediately:

- **3rd file / 500 lines**: about to read 3rd file OR total >500 lines → dispatch remaining
- **Debug × 2**: same bug, 2 failed fixes → dispatch root cause analysis
- **search_web**: about to search → consider dispatching (subagent has google_web_search)

Counters accumulate within a task (= user request + all follow-up). New unrelated request resets.

## Calibration examples

### ✅ Correctly exempt

| Task | Why exempt |
|------|-----------|
| "Fix the typo at line 42 of formatter.ts" | File named, location known, no exploration |
| "Run `npm install react-router-dom`" | Command given, no files needed |
| "Write me an email regex" | Pure knowledge, no files |
| Deterministic workflow commands | No discovery needed |
| "Update documentation" | Writing task — main agent has full context + better prose |
| "Write a React component" | Authoring task — subagent output quality insufficient |

### ❌ Must dispatch

| Task | Dispatch as |
|------|-------------|
| "Fix the formatter typo" (no file specified) | "find formatter files and identify typos" |
| "App is crashing, investigate" | Targeted diagnosis template |
| "Research technology X" | Research task |
| "Analyze code architecture" | Code analysis template |

### The "targeted question" pattern

Before reading ANY file, ask: **"What specific question am I trying to answer?"**
If you can articulate it → dispatch instead of reading the file yourself.

| Instead of reading... | Ask the subagent... |
|-----------------------|---------------------|
| A 1300-line index.js | "Does index.js have uncaughtException handling?" |
| Multiple feature files | "How does autoApprove work? Which files interact?" |
| Log files for errors | "Search last 100 lines for errors. Summarize." |

## Dispatch execution

sessionDir = `<your-session-directory>`

### Step 1: Write task

Write task-specific instructions to `$sessionDir/subagent_task.txt`.
Keep it focused (~50-100 tokens). Include: role statement, numbered steps, specific files,
negative constraints.

### Step 2: Append context (optional, reusable)

Append session decisions and facts to `$sessionDir/dispatch_context.md`.
**The dispatch script automatically injects this file into every subagent call** —
you never need to re-read it or manually concatenate it. Just append new facts
as the session progresses. If you dispatch 5 times in one session, all 5 calls
automatically include the accumulated context.

Do NOT put task-specific instructions here — those go in subagent_task.txt.
Context file is for: decisions made, environment facts, paths tried and rejected.

### Step 3: Run

```bash
bash /path/to/skills/cli-subagent/scripts/dispatch.sh "$sessionDir" "taskname"
```

The script handles everything: model selection, working directory, prompt assembly,
activity monitoring, dual-auth fallback, and result extraction. You do not need to
know or specify any of these details.

**Serial only**: One dispatch at a time. Wait for the current dispatch to complete
before starting another. The script enforces this with a lock file.

The task-name (2nd argument) is used to name output files (`subagent_result_taskname.md`).
Use descriptive names like `research`, `diagnosis`, `review`.

### Step 4: Wait for result

After dispatching, use `command_status` to block-wait (zero token cost):

```
command_status(CommandId=<id>, WaitDurationSeconds=300)
if output contains DISPATCH_DONE → read result
if output contains DISPATCH_FAILED → report to user, stop
if still RUNNING (300s expired) → call command_status again (same args)
```

**CRITICAL: Your ONLY job is to wait. NEVER intervene.**

- The dispatch script handles ALL failure modes internally: 429 retry,
  dual-channel fallback, connect timeout. You do not need to detect or
  handle any of these.
- Do NOT assume the subagent is stuck. Tasks can legitimately take 5+ minutes
  (228s of pure thinking has been observed in normal operation).
- Do NOT kill the command, send input, read status files, or take any action
  other than calling `command_status` again.
- `command_status` produces zero stdout during execution. It will return ONLY
  when the dispatch finishes. A 300s timeout simply means the task is still
  running — call `command_status` again immediately.
- There is no limit to how many times you may call `command_status`. Each call
  costs zero tokens.

### Step 5: Read result

Read the result with `view_file`:
- `$sessionDir/subagent_result_<task-name>.md`

The file contains **only** the subagent's response in structured Markdown:
```markdown
## Summary
1-3 sentence conclusion.

## Confidence
high

## Findings
- ...
```

The `## Summary` section is self-contained — use it to decide next steps.
Read `## Findings` and `## Modifications` only when the summary raises questions.
If result contradicts your analysis, report discrepancy to user — don't silently pick one.

## Environment notes

The dispatch script handles: model selection (configurable via `GEMINI_SUBAGENT_MODEL`),
`--yolo` + `--policy` (security model), stream-json output, and all CLI flags.
You do not need to know or specify any of these details.

The script monitors subagent activity in real-time and automatically handles:
- Phase-aware timeout detection (stuck thinking vs normal tool execution)
- Dual-auth fallback (free → paid on rate limit/stuck)
- Result extraction (slim Markdown with response only, no stats noise)

## Prompt templates

| Task Type | Template |
|-----------|----------|
| Understand a codebase | Code Analysis |
| Find bugs/issues | Code Review |
| Generate docs/guides | Documentation |
| Debug a crash/failure | Targeted Diagnosis |

### Code Analysis

```
You are a code analysis subagent. Analyze [target directory].
Task:
1. Read the source files
2. Identify purpose, architecture, key components
3. [Specific analysis request]

If a file cannot be read, note "UNREADABLE: <path>".
```

### Code Review

```
You are a code review subagent. Review [filename] for:
1. Bugs and potential issues  2. Performance concerns
3. Security vulnerabilities   4. Code quality improvements
If unsure, set severity to "info" and note uncertainty.
```

### Documentation

```
You are a documentation subagent. Generate documentation for [target].
Read source files and cover: public API surface, parameter types, usage examples.
```

### Targeted Diagnosis (highest ROI)

```
You are a diagnostic subagent.
Problem: [describe symptom]
Files to examine:
1. [file1] — I need to know: [specific question]
2. [file2] — I need to know: [specific question]
If a file cannot be read, answer "FILE_UNREADABLE".
If cannot answer from file content alone, say so explicitly.
```
