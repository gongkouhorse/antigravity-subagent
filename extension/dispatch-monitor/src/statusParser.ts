import * as path from "path";
import type { SubagentStatus } from "./types.js";

/**
 * Parse the KEY=VALUE content of a subagent_status*.txt file.
 *
 * File format (each line):
 *   STATUS=running
 *   CHANNEL=free
 *   PHASE=thinking
 *   TOOL_CALLS=3
 *   LAST_EVENT=tool_use (read_file)
 *   LAST_EVENT_TIME=2026-04-15T10:30:00+08:00
 *   ELAPSED=45s
 *   FALLBACK_REASON=connect_timeout_60s   (optional)
 */
export function parseStatusFile(
  content: string,
  filePath: string
): SubagentStatus | null {
  const lines = content.trim().split("\n");
  if (lines.length === 0) {
    return null;
  }

  const fields = new Map<string, string>();
  for (const line of lines) {
    const eqIdx = line.indexOf("=");
    if (eqIdx > 0) {
      const key = line.slice(0, eqIdx).trim();
      const value = line.slice(eqIdx + 1).trim();
      fields.set(key, value);
    }
  }

  const status = fields.get("STATUS");
  if (!status) {
    return null;
  }

  // Extract task name from filename:
  //   subagent_status.txt       → ""  (default/unnamed)
  //   subagent_status_research.txt → "research"
  const basename = path.basename(filePath, ".txt");
  const taskName = basename.startsWith("subagent_status_")
    ? basename.slice("subagent_status_".length)
    : "";

  // Session ID = parent directory name (conversation ID)
  const sessionId = path.basename(path.dirname(filePath));

  return {
    filePath,
    taskName,
    sessionId,
    status,
    channel: fields.get("CHANNEL") ?? "unknown",
    phase: fields.get("PHASE") ?? "unknown",
    toolCalls: parseInt(fields.get("TOOL_CALLS") ?? "0", 10) || 0,
    lastEvent: fields.get("LAST_EVENT") ?? "",
    lastEventTime: fields.get("LAST_EVENT_TIME") ?? "",
    elapsed: fields.get("ELAPSED") ?? "0s",
    fallbackReason: fields.get("FALLBACK_REASON"),
    updatedAt: Date.now(),
  };
}

/** Check if a filename matches subagent_status*.txt pattern */
export function isStatusFile(filename: string): boolean {
  return filename.startsWith("subagent_status") && filename.endsWith(".txt");
}
