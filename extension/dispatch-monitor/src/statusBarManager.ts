import * as vscode from "vscode";
import type { SubagentStatus, PhaseDisplay } from "./types.js";

/**
 * Phase → display mapping.
 *
 * VS Code ThemeColor IDs:
 *   statusBarItem.warningBackground  — yellow/orange
 *   statusBarItem.errorBackground    — red
 *   (default)                        — normal status bar color
 *
 * Codicon animation: $(sync~spin) adds spin animation
 */
const PHASE_MAP: Record<string, PhaseDisplay> = {
  connecting: {
    icon: "$(loading~spin)",
    label: "connecting",
  },
  starting: {
    icon: "$(loading~spin)",
    label: "starting",
  },
  thinking: {
    icon: "$(sync~spin)",
    label: "thinking",
  },
  tool_executing: {
    icon: "$(tools~spin)",
    label: "executing",
  },
  complete: {
    icon: "$(check)",
    label: "done",
  },
  error: {
    icon: "$(error)",
    label: "failed",
    color: "statusBarItem.errorBackground",
  },
};

/**
 * Manages VS Code status bar items for active subagent dispatches.
 *
 * Each active dispatch (identified by filePath) gets its own StatusBarItem.
 * Completed/failed items auto-hide after a configurable delay.
 */
export class StatusBarManager {
  private items = new Map<string, vscode.StatusBarItem>();
  private hideTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private autoHideDelay: number;

  constructor(autoHideDelay: number = 3000) {
    this.autoHideDelay = autoHideDelay;
  }

  /**
   * Update the status bar for a given dispatch.
   * Creates item if it doesn't exist, updates if it does.
   */
  update(status: SubagentStatus): void {
    // Cancel any pending hide timer
    const existingTimer = this.hideTimers.get(status.filePath);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.hideTimers.delete(status.filePath);
    }

    let item = this.items.get(status.filePath);
    if (!item) {
      // Priority: slightly above default (0) so it's visible but not intrusive
      item = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left,
        -10
      );
      item.command = {
        command: "dispatchMonitor.openStatusFile",
        arguments: [status.filePath],
        title: "Open Status File",
      };
      this.items.set(status.filePath, item);
    }

    const phase = PHASE_MAP[status.phase] ?? {
      icon: "$(question)",
      label: status.phase,
    };

    // Build display text
    const taskLabel = status.taskName || "dispatch";
    const toolsStr =
      status.toolCalls > 0 ? ` | ${status.toolCalls} tools` : "";
    const elapsedStr = status.elapsed !== "0s" ? ` | ${status.elapsed}` : "";

    // Fallback indicator
    const fallbackStr = status.fallbackReason ? " ⤳" : "";

    item.text = `${phase.icon} ${taskLabel}: ${phase.label}${toolsStr}${elapsedStr}${fallbackStr}`;

    // Tooltip with full details
    const tooltipLines = [
      `**Dispatch Monitor** — Subagent Status`,
      ``,
      `**Task:** ${taskLabel}`,
      `**Status:** ${status.status}`,
      `**Phase:** ${status.phase}`,
      `**Channel:** ${status.channel}`,
      `**Tool Calls:** ${status.toolCalls}`,
      `**Elapsed:** ${status.elapsed}`,
      `**Last Event:** ${status.lastEvent}`,
    ];
    if (status.fallbackReason) {
      tooltipLines.push(`**Fallback Reason:** ${status.fallbackReason}`);
    }
    tooltipLines.push(``, `_Click to open status file_`);

    const tooltip = new vscode.MarkdownString(tooltipLines.join("\n"));
    item.tooltip = tooltip;

    // Background color based on status
    if (status.status === "failed") {
      item.backgroundColor = new vscode.ThemeColor(
        "statusBarItem.errorBackground"
      );
    } else if (status.fallbackReason && status.status === "running") {
      item.backgroundColor = new vscode.ThemeColor(
        "statusBarItem.warningBackground"
      );
    } else {
      item.backgroundColor = undefined;
    }

    item.show();

    // Auto-hide on terminal states
    if (status.status === "done" || status.status === "failed") {
      this.scheduleHide(status.filePath);
    }
  }

  /** Remove a specific dispatch from the status bar */
  remove(filePath: string): void {
    const timer = this.hideTimers.get(filePath);
    if (timer) {
      clearTimeout(timer);
      this.hideTimers.delete(filePath);
    }
    const item = this.items.get(filePath);
    if (item) {
      item.dispose();
      this.items.delete(filePath);
    }
  }

  /** Update the auto-hide delay setting */
  setAutoHideDelay(ms: number): void {
    this.autoHideDelay = ms;
  }

  /** Get the number of currently visible items */
  get activeCount(): number {
    return this.items.size;
  }

  /** Dispose all items */
  dispose(): void {
    for (const timer of this.hideTimers.values()) {
      clearTimeout(timer);
    }
    this.hideTimers.clear();
    for (const item of this.items.values()) {
      item.dispose();
    }
    this.items.clear();
  }

  private scheduleHide(filePath: string): void {
    const timer = setTimeout(() => {
      this.remove(filePath);
    }, this.autoHideDelay);
    this.hideTimers.set(filePath, timer);
  }
}
