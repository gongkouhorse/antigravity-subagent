# Integration Example

This example shows how to integrate the subagent dispatch system into your
AI agent's workflow (e.g., as a skill/tool for VS Code Copilot, Cursor, etc.).

## Basic Dispatch (Shell)

```bash
#!/bin/bash
# Example: dispatch a code analysis task

SESSION_DIR="/tmp/subagent_session_$$"
mkdir -p "$SESSION_DIR"

# Whitelist only the project paths the subagent should touch
export GEMINI_SUBAGENT_INCLUDE_DIRS="/path/to/project"

# 1. Write the task
cat > "$SESSION_DIR/subagent_task.txt" << 'EOF'
You are a code analysis subagent. Analyze the project at /path/to/project.
Task:
1. Read the main source files
2. Identify the architecture and key components
3. List all external dependencies
4. Note any potential issues or code smells

If a file cannot be read, note "UNREADABLE: <path>".
EOF

# 2. Optionally add context
cat > "$SESSION_DIR/dispatch_context.md" << 'EOF'
- Project uses TypeScript with Node.js
- Focus on the src/ directory
- Known issue: some tests are flaky
EOF

# 3. Run dispatch
bash /path/to/skills/cli-subagent/scripts/dispatch.sh "$SESSION_DIR" "analysis"

# 4. Read result
cat "$SESSION_DIR/subagent_result_analysis.md"
```

## Agent Integration Pattern

For AI agents (the orchestrator calling the subagent):

```
Step 1: Write task
  → write_to_file("$sessionDir/subagent_task.txt", task_instructions)

Step 2: Append context (if needed)
  → write_to_file("$sessionDir/dispatch_context.md", session_facts)

Step 3: Run dispatch
  → run_command("bash dispatch.sh $sessionDir taskname")
  → save command_id

Step 4: Wait (zero context cost)
  → loop:
      status = command_status(command_id, wait=300)
      if "DISPATCH_DONE" in status → break
      if "DISPATCH_FAILED" in status → report error, break
      else → continue (task still running)

Step 5: Read result
  → view_file("$sessionDir/subagent_result_taskname.md")
  → Use ## Summary to decide next steps
  → Read ## Findings only if summary raises questions
```

## Task Templates

### Research Task

```
You are a research subagent.
Task: Research [topic] and provide:
1. What it is and how it works
2. Pros and cons
3. Comparison with alternatives
4. Recommendation for our use case

Use google_web_search for current information.
```

### Diagnostic Task

```
You are a diagnostic subagent.
Problem: [describe symptom/error]
Files to examine:
1. [file1] — check for: [specific thing]
2. [file2] — check for: [specific thing]

Expected behavior: [what should happen]
Actual behavior: [what actually happens]

If a file cannot be read, answer "FILE_UNREADABLE".
If cannot answer from file content alone, say so explicitly.
```

### Code Review Task

```
You are a code review subagent. Review the changes in [directory/file].
Focus on:
1. Bugs and logic errors
2. Security vulnerabilities
3. Performance issues
4. Code quality and readability

For each finding, rate severity: critical | major | minor | info.
If unsure about a finding, set severity to "info" and note uncertainty.
```

### Batch Refactor Task

```
You are a refactoring subagent.
Task: In all files under [directory], replace [old pattern] with [new pattern].
Rules:
1. Only modify files matching *.ts
2. Do NOT modify test files (*_test.ts, *.spec.ts)
3. Preserve existing formatting
4. List all modified files in ## Modifications with diffs
```

## Environment Variables

| Variable | Purpose | Example |
|----------|---------|---------|
| `DISPATCH_AUTH` | Force auth channel | `paid` |
| `GEMINI_CLI_HOME` | CLI config isolation | `~/.gemini-cli` |
| `GEMINI_SUBAGENT_MODEL` | Override model | `gemini-3.1-pro-preview` |
| `GEMINI_SUBAGENT_WORK_FREE` | Free workspace path | `~/.gemini-cli/subagent_workspace` |
| `GEMINI_SUBAGENT_WORK_PAID` | Paid workspace path | `~/.gemini-cli/workspace-paid` |
| `GEMINI_SUBAGENT_INCLUDE_DIRS` | File access dirs (colon-separated) | `/home/user:/projects` |
