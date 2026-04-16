/**
 * Parsed fields from a subagent_status*.txt file.
 *
 * Format (written by dispatch.sh watchdog):
 *   STATUS=running|done|failed
 *   CHANNEL=free|paid|paid (fallback)
 *   PHASE=connecting|starting|thinking|tool_executing|complete|error
 *   TOOL_CALLS=N
 *   LAST_EVENT=init|tool_use|tool_result|message|...
 *   LAST_EVENT_TIME=ISO-8601
 *   ELAPSED=Ns
 *   [optional: FALLBACK_REASON=...]
 */
export interface SubagentStatus {
  /** Absolute path to the status file */
  filePath: string;

  /** Extracted task name from filename (e.g. "research" from subagent_status_research.txt) */
  taskName: string;

  /** Conversation/session ID (dirname of status file) */
  sessionId: string;

  /** running | done | failed */
  status: string;

  /** free | paid | paid (fallback) */
  channel: string;

  /** connecting | starting | thinking | tool_executing | complete | error */
  phase: string;

  /** Number of tool_use events observed */
  toolCalls: number;

  /** Last event type (e.g. "tool_use (read_file)") */
  lastEvent: string;

  /** ISO-8601 timestamp of last event */
  lastEventTime: string;

  /** Elapsed time string (e.g. "45s") */
  elapsed: string;

  /** Optional fallback reason */
  fallbackReason?: string;

  /** Timestamp when this record was last updated (local) */
  updatedAt: number;
}

/** Phase-to-display mapping */
export interface PhaseDisplay {
  icon: string;
  label: string;
  color?: string;
}
