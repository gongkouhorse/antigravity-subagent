#!/bin/bash
# CLI Subagent Dispatch Script — Watchdog + Dual Auth Auto-Fallback
# Usage: dispatch.sh <session-dir> [task-name]
#
# This script handles all mechanical details of subagent dispatch:
# model selection, working directory, prompt assembly, streaming event
# monitoring, phase-aware timeout, dual-auth fallback, result extraction.
#
# Architecture:
#   gemini -o stream-json → events.jsonl (structured JSONL event stream)
#   watchdog (background)  → monitors events, kills on stuck, heartbeats stdout
#   extract_result()       → slim result.md (response only) + stats.json
#
# Dual-auth fallback (transparent to agent):
#   Default: free channel (Google OAuth, subagent_workspace)
#   Fallback: paid channel (GEMINI_API_KEY, workspace-paid)
#   Override via DISPATCH_AUTH env var: free | paid | auto (default: auto)
#   Agent never sees DISPATCH_AUTH — it's for operator use only.
#
# Serial dispatch: only one dispatch per session at a time (lock file enforced).
#
# The agent only needs to:
#   1. Write task to $SESSION_DIR/subagent_task.txt
#   2. Optionally append context to $SESSION_DIR/dispatch_context.md
#   3. Run this script with an optional task-name
#   4. Loop command_status(Wait=300) until DISPATCH_DONE or DISPATCH_FAILED
#   5. Read $SESSION_DIR/subagent_result[_name].md (plain Markdown, directly readable)

SESSION_DIR="$1"
TASK_NAME="${2:-}"

# === Configuration — EDIT THESE PATHS ===
# Path to this skill directory (parent of scripts/)
SKILL_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Working directories for Gemini CLI (clean dirs to minimize token overhead)
WORK_DIR_FREE="${GEMINI_SUBAGENT_WORK_FREE:-$HOME/.gemini-cli/subagent_workspace}"
WORK_DIR_PAID="${GEMINI_SUBAGENT_WORK_PAID:-$HOME/.gemini-cli/workspace-paid}"

# Auth mode: auto | free | paid (operator override, not documented to agent)
AUTH_MODE="${DISPATCH_AUTH:-auto}"

# Model to use (must be specified explicitly — auto routing adds 1.2-14x latency)
GEMINI_MODEL="${GEMINI_SUBAGENT_MODEL:-gemini-3.1-pro-preview}"

# Include directories for subagent file access.
# Empty by default: users must explicitly whitelist project paths.
INCLUDE_DIRS="${GEMINI_SUBAGENT_INCLUDE_DIRS:-}"

# Timeout (seconds)
CONNECT_TIMEOUT=60    # start → init event (catches connection failures)
# After init: NO time-based timeout. Fallback triggered only by:
#   1. 429/RESOURCE_EXHAUSTED in stderr (immediate)
#   2. gemini process exits with error
# Rationale: model thinking can legitimately take 260s+ (observed in practice).
# stream-json emits no events during thinking, so time gaps are not a signal.

POLL_INTERVAL=3        # Watchdog polling interval

# === Derived file paths ===
suffix="${TASK_NAME:+_${TASK_NAME}}"
RESULT_FILE="$SESSION_DIR/subagent_result${suffix}.md"
STATS_FILE="$SESSION_DIR/subagent_stats${suffix}.json"
EVENTS_FILE="$SESSION_DIR/subagent_events${suffix}.jsonl"
DEBUG_FILE="$SESSION_DIR/subagent_debug${suffix}.log"
STATUS_FILE="$SESSION_DIR/subagent_status${suffix}.txt"
SIGNAL_FILE="$SESSION_DIR/.watchdog_signal${suffix}"
LOCK_FILE="$SESSION_DIR/.dispatch_lock"

# === Validation ===
if [ -z "$SESSION_DIR" ]; then
  echo "Usage: dispatch.sh <session-dir> [task-name]" >&2
  exit 1
fi

if [ ! -f "$SESSION_DIR/subagent_task.txt" ]; then
  echo "Error: $SESSION_DIR/subagent_task.txt not found" >&2
  exit 1
fi

# === Resolve gemini CLI ===
# Try standard PATH first, then check nvm installation
GEMINI_BIN=$(which gemini 2>/dev/null)

if [ -z "$GEMINI_BIN" ]; then
  # nvm may not be in PATH for non-interactive shells
  # Auto-discover Node.js bin directory
  for node_bin in "$HOME"/.nvm/versions/node/v*/bin; do
    if [ -x "$node_bin/gemini" ]; then
      GEMINI_BIN="$node_bin/gemini"
      export PATH="$node_bin:$PATH"
      break
    fi
  done
fi

if [ -z "$GEMINI_BIN" ]; then
  echo "ERROR: gemini CLI not found on PATH" >&2
  echo "Install with: npm install -g @google/gemini-cli" >&2
  exit 1
fi

# === Serial lock (one dispatch at a time) ===
exec 9> "${LOCK_FILE}.lock"
if ! flock -n 9; then
  echo "ERROR: dispatch already running (PID=$(cat "$LOCK_FILE" 2>/dev/null))" >&2
  exit 1
fi
echo $$ > "$LOCK_FILE"
trap 'rm -f "$LOCK_FILE" "${LOCK_FILE}.lock" "$SIGNAL_FILE"' EXIT

# === Print result path (first line of stdout, agent can locate output) ===
echo "DISPATCH_RESULT=$RESULT_FILE"

# === Assemble prompt: task + background context + output protocol ===
task=$(cat "$SESSION_DIR/subagent_task.txt")
ctx=$(cat "$SESSION_DIR/dispatch_context.md" 2>/dev/null || true)
proto=$(cat "$SKILL_DIR/references/output_protocol.txt")

prompt="${task}

===BACKGROUND===
${ctx}

===OUTPUT_PROTOCOL===
${proto}"

# ============================================================
# STATUS FILE WRITER
# Atomic write to status file (user-visible progress).
# ============================================================
write_status() {
  local status=$1 channel=$2 phase=$3 tools=$4 event=$5 time=$6 elapsed=$7 extra=$8
  cat > "$STATUS_FILE" <<EOF
STATUS=$status
CHANNEL=$channel
PHASE=$phase
TOOL_CALLS=$tools
LAST_EVENT=$event
LAST_EVENT_TIME=$time
ELAPSED=$elapsed
${extra:+$extra}
EOF
}

# ============================================================
# WATCHDOG
# Background process that monitors events.jsonl for activity.
# Kills gemini if stuck. Outputs heartbeats to stdout.
# ============================================================
_watchdog() {
  local pid=$1
  local channel=$2
  local extra_status="${3:-}"
  local start_time=$(date +%s)
  local last_event_time=$start_time
  local first_activity=false
  local tool_calls=0
  local last_type="init"
  local last_detail="init"
  local last_line_count=0

  while kill -0 "$pid" 2>/dev/null; do
    sleep "$POLL_INTERVAL"
    local now=$(date +%s)
    local gap=$((now - last_event_time))
    local elapsed=$((now - start_time))

    # --- Parse new events from JSONL ---
    if [ -f "$EVENTS_FILE" ]; then
      local current_lines
      current_lines=$(wc -l < "$EVENTS_FILE" 2>/dev/null || echo 0)
      if [ "$current_lines" -gt "$last_line_count" ]; then
        # New complete lines appeared — process ALL new lines to avoid skipping
        # events emitted rapidly between polls (e.g. tool_use → tool_result)
        local new_lines
        new_lines=$(sed -n "$((last_line_count + 1)),${current_lines}p" "$EVENTS_FILE" 2>/dev/null)
        if [ -n "$new_lines" ]; then
          while IFS= read -r latest; do
            [ -z "$latest" ] && continue
            local new_type
            new_type=$(echo "$latest" | jq -r '.type // empty' 2>/dev/null)
            if [ -n "$new_type" ]; then
              last_event_time=$now
              last_type="$new_type"

              # Extract tool name for richer status display
              local tool_name
              tool_name=$(echo "$latest" | jq -r '.tool_name // empty' 2>/dev/null)
              if [ -n "$tool_name" ]; then
                last_detail="$new_type ($tool_name)"
              else
                last_detail="$new_type"
              fi

              case "$new_type" in
                tool_use)
                  tool_calls=$((tool_calls + 1))
                  first_activity=true
                  ;;
                tool_result|message)
                  first_activity=true
                  ;;
              esac
            fi
          done <<< "$new_lines"
          last_line_count=$current_lines
        fi
      fi
    fi

    # --- Determine current phase ---
    local phase
    local init_seen=false
    if [ "$last_line_count" -gt 0 ]; then
      init_seen=true
    fi

    if [ "$init_seen" = false ]; then
      phase="connecting"
    elif [ "$first_activity" = false ]; then
      phase="thinking"
    elif [ "$last_type" = "tool_use" ]; then
      phase="tool_executing"
    else
      phase="thinking"
    fi

    # NOTE: 429 / rate limit detection is NOT done here.
    # Gemini CLI has its own retryWithBackoff mechanism. Killing on first
    # 429 appearance in stderr prevents CLI from ever reaching Attempt 2+.
    # Instead, we let CLI exhaust its retries and exit on its own.
    # should_fallback() checks for 429 in logs AFTER CLI exits.

    # --- Connection timeout (only before init event) ---
    local timed_out=false
    local timeout_reason=""
    if [ "$phase" = "connecting" ] && [ "$gap" -ge "$CONNECT_TIMEOUT" ]; then
      timed_out=true
      timeout_reason="connect_timeout_${CONNECT_TIMEOUT}s"
    fi
    # After init: no time-based timeout. Model thinking can take 260s+.
    # Fallback relies solely on CLI exit code + 429 log detection.

    # --- Update status file (user can view manually, heartbeat for humans) ---
    # Heartbeat deliberately NOT written to stdout: command_status should
    # block until DISPATCH_DONE/FAILED, not wake on every heartbeat.
    write_status "running" "$channel" "$phase" "$tool_calls" \
      "$last_detail" "$(date -Iseconds)" "${elapsed}s" "$extra_status"

    # --- Kill on timeout ---
    if [ "$timed_out" = true ]; then
      echo "WATCHDOG_KILL: reason=$timeout_reason"
      echo "$timeout_reason" > "$SIGNAL_FILE"
      kill -9 "$pid" 2>/dev/null
      return
    fi
  done
  # Process exited on its own — watchdog exits naturally
}

# ============================================================
# RESULT EXTRACTION
# Extracts response from stream-json events → slim result.md
# Stores stats separately → stats.json (not read by agent)
# ============================================================
extract_result() {
  local channel=$1
  local is_fallback=$2  # true or false

  # --- Slim result for agent (response only, plain Markdown) ---
  # stream-json splits assistant responses into multiple delta messages.
  # Concatenate all assistant message content fragments with jq -s (slurp).
  local response
  response=$(jq -R 'fromjson? | select(.type=="message" and .role=="assistant") | .content' \
    "$EVENTS_FILE" 2>/dev/null | jq -s -r 'join("")')

  if [ -n "$response" ] && [ "$response" != "null" ]; then
    printf '%s\n' "$response" > "$RESULT_FILE"
  else
    echo 'ERROR: No response extracted from subagent output. Check events file for details.' > "$RESULT_FILE"
  fi

  # --- Stats for debugging (never read by agent) ---
  # Use jq -s (slurp) for JSONL: reads all lines into an array first
  jq -n -R '
    [inputs | fromjson?] as $events |
    {
      channel: "'"$channel"'",
      fallback: '"$is_fallback"',
      model: ($events | map(select(.type=="init") | .model)[0] // "unknown"),
      session_id: ($events | map(select(.type=="init") | .session_id)[0] // "unknown"),
      tool_calls: ($events | map(select(.type=="tool_use")) | length),
      stats: ($events | map(select(.type=="result") | .stats)[0] // {})
    }' "$EVENTS_FILE" > "$STATS_FILE" 2>/dev/null || true
}

# ============================================================
# RUN WITH WATCHDOG
# Launches gemini with stream-json output + background watchdog.
# Returns gemini's exit code.
# ============================================================
run_with_watchdog() {
  local work_dir=$1
  local channel=$2
  local extra_status="${3:-}"

  # Clean previous attempt files
  rm -f "$EVENTS_FILE" "$SIGNAL_FILE"
  : > "$EVENTS_FILE"   # Create empty file so watchdog can start reading
  : > "$DEBUG_FILE"

  write_status "running" "$channel" "starting" 0 "init" "$(date -Iseconds)" "0s" "$extra_status"

  # Ensure working directory exists
  mkdir -p "$work_dir" 2>/dev/null

  # Launch gemini with stream-json output.
  # stdout → events.jsonl (structured JSONL, parsed by watchdog)
  # stderr → debug.log (CLI noise, 429 detection)
  cd "$work_dir" || return 1

  # Build include-directories arguments
  local include_args=()
  if [ -n "$INCLUDE_DIRS" ]; then
    IFS=':' read -ra dirs <<< "$INCLUDE_DIRS"
    for dir in "${dirs[@]}"; do
      [ -z "$dir" ] && continue
      include_args+=(--include-directories "$dir")
    done
  fi

  local gemini_env=()
  if [ -n "${GEMINI_CLI_HOME:-}" ]; then
    gemini_env=(env "GEMINI_CLI_HOME=$GEMINI_CLI_HOME")
  fi

  echo "$prompt" | \
    "${gemini_env[@]}" "$GEMINI_BIN" \
      -m "$GEMINI_MODEL" \
      -p "Execute the task instructions provided via stdin." \
      -o stream-json \
      --yolo \
      --policy "$SKILL_DIR/policies/subagent_safety.toml" \
      "${include_args[@]}" \
      > "$EVENTS_FILE" 2>"$DEBUG_FILE" &
  local gemini_pid=$!

  # Launch watchdog (monitors events, kills on stuck, heartbeats stdout)
  _watchdog "$gemini_pid" "$channel" "$extra_status" &
  local wd_pid=$!

  # Wait for gemini to complete or be killed by watchdog
  wait $gemini_pid 2>/dev/null
  local exit_code=$?

  # Stop watchdog
  kill $wd_pid 2>/dev/null
  wait $wd_pid 2>/dev/null

  # Override exit code if watchdog killed the process.
  # Gemini CLI may trap SIGTERM and exit 0, making exit code unreliable.
  # The signal file is the ground truth for watchdog kills.
  if [ -f "$SIGNAL_FILE" ] && [ "$exit_code" -eq 0 ]; then
    exit_code=137  # Simulate SIGKILL exit code
  fi

  return $exit_code
}

# ============================================================
# HELPER: Should we fallback to paid channel?
# ============================================================
should_fallback() {
  local exit_code=$1
  # Watchdog killed it (signal file exists — e.g. connect timeout)
  [ -f "$SIGNAL_FILE" ] && return 0
  # CLI exited with error AND rate limit indicators in logs.
  # exit_code check is required: if CLI retried 429 internally and
  # eventually succeeded (exit 0), we must NOT trigger fallback —
  # the 429 in stderr is just a log of a recovered transient error.
  [ "$exit_code" -ne 0 ] && \
    grep -qiE '429|RESOURCE_EXHAUSTED|Too Many Requests|quota.*exceeded' "$DEBUG_FILE" 2>/dev/null && \
    return 0
  return 1
}

# ============================================================
# HELPER: Count tool calls from events
# ============================================================
count_tools() {
  jq -R 'fromjson? | select(.type=="tool_use") | 1' "$EVENTS_FILE" 2>/dev/null | jq -s 'length' 2>/dev/null || echo 0
}

# ============================================================
# HELPER: Get elapsed from status file
# ============================================================
get_elapsed() {
  grep '^ELAPSED=' "$STATUS_FILE" 2>/dev/null | cut -d= -f2 || echo "unknown"
}

# ============================================================
# MAIN EXECUTION
# ============================================================
case "$AUTH_MODE" in
  free)
    # Free only, no fallback
    echo "DISPATCH_CHANNEL=free" >&2
    run_with_watchdog "$WORK_DIR_FREE" "free"
    exit_code=$?
    if [ "$exit_code" -eq 0 ]; then
      extract_result "free" false
      echo "DISPATCH_DONE: channel=free tools=$(count_tools) elapsed=$(get_elapsed)"
      write_status "done" "free" "complete" "$(count_tools)" "result" "$(date -Iseconds)" "$(get_elapsed)"
    else
      echo "DISPATCH_FAILED: channel=free exit_code=$exit_code"
      write_status "failed" "free" "error" "$(count_tools)" "error" "$(date -Iseconds)" "$(get_elapsed)"
      exit 1
    fi
    ;;

  paid)
    # Paid only, skip free
    echo "DISPATCH_CHANNEL=paid" >&2
    run_with_watchdog "$WORK_DIR_PAID" "paid"
    exit_code=$?
    if [ "$exit_code" -eq 0 ]; then
      extract_result "paid" false
      echo "DISPATCH_DONE: channel=paid tools=$(count_tools) elapsed=$(get_elapsed)"
      write_status "done" "paid" "complete" "$(count_tools)" "result" "$(date -Iseconds)" "$(get_elapsed)"
    else
      echo "DISPATCH_FAILED: channel=paid exit_code=$exit_code"
      write_status "failed" "paid" "error" "$(count_tools)" "error" "$(date -Iseconds)" "$(get_elapsed)"
      exit 1
    fi
    ;;

  auto|*)
    # Try free first, fallback to paid on stuck/429
    echo "DISPATCH_CHANNEL=free (auto)" >&2
    run_with_watchdog "$WORK_DIR_FREE" "free"
    free_exit=$?

    if should_fallback "$free_exit"; then
      # --- Fallback to paid channel ---
      reason=$(cat "$SIGNAL_FILE" 2>/dev/null || echo "exit_${free_exit}")
      echo "DISPATCH_FALLBACK: free→paid reason=$reason"

      # Preserve free attempt files for debugging
      cp "$EVENTS_FILE" "${EVENTS_FILE%.jsonl}_free_attempt.jsonl" 2>/dev/null
      cp "$DEBUG_FILE" "${DEBUG_FILE%.log}_free_attempt.log" 2>/dev/null

      # Retry on paid channel
      run_with_watchdog "$WORK_DIR_PAID" "paid" "FALLBACK_REASON=$reason"
      paid_exit=$?

      if [ "$paid_exit" -eq 0 ]; then
        extract_result "paid" true
        tc=$(count_tools)
        el=$(get_elapsed)
        echo "DISPATCH_DONE: channel=paid(fallback) tools=$tc elapsed=$el"
        write_status "done" "paid (fallback)" "complete" "$tc" "result" "$(date -Iseconds)" "$el" "FALLBACK_REASON=$reason"
      else
        paid_reason=$(cat "$SIGNAL_FILE" 2>/dev/null || echo "exit_${paid_exit}")
        echo "DISPATCH_FAILED: both channels failed (free=$reason, paid=$paid_reason)"
        write_status "failed" "paid (fallback)" "error" "$(count_tools)" "error" "$(date -Iseconds)" "$(get_elapsed)" "FALLBACK_REASON=$reason"
        exit 1
      fi

    elif [ "$free_exit" -eq 0 ]; then
      # --- Free succeeded ---
      extract_result "free" false
      tc=$(count_tools)
      el=$(get_elapsed)
      echo "DISPATCH_DONE: channel=free tools=$tc elapsed=$el"
      write_status "done" "free" "complete" "$tc" "result" "$(date -Iseconds)" "$el"

    else
      # --- Free failed, not rate-limited (don't fallback) ---
      echo "DISPATCH_FAILED: channel=free exit_code=$free_exit (not rate-limited, no fallback)"
      write_status "failed" "free" "error" "$(count_tools)" "error" "$(date -Iseconds)" "$(get_elapsed)"
      exit 1
    fi
    ;;
esac
