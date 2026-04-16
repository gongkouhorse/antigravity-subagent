import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { BrainWatcher } from "./brainWatcher.js";
import { StatusBarManager } from "./statusBarManager.js";
import type { SubagentStatus } from "./types.js";

/** Default brain directory path */
function defaultBrainDir(): string {
  return path.join(os.homedir(), ".gemini", "antigravity", "brain");
}

/** Resolve configured brain directory */
function getConfiguredBrainDir(): string {
  const config = vscode.workspace.getConfiguration("dispatchMonitor");
  const custom = config.get<string>("brainDir", "").trim();
  if (custom) {
    // Expand ~ at start
    if (custom.startsWith("~")) {
      return path.join(os.homedir(), custom.slice(1));
    }
    return custom;
  }
  return defaultBrainDir();
}

export function activate(context: vscode.ExtensionContext): void {
  const config = vscode.workspace.getConfiguration("dispatchMonitor");

  // Check if enabled
  if (!config.get<boolean>("enabled", true)) {
    return;
  }

  const autoHideDelay = config.get<number>("autoHideDelay", 3000);
  const brainDir = getConfiguredBrainDir();

  // Initialize components
  const statusBar = new StatusBarManager(autoHideDelay);
  const watcher = new BrainWatcher(brainDir);

  // Handle status updates from watcher
  watcher.on("status", (status: SubagentStatus) => {
    statusBar.update(status);
  });

  // --- Commands ---

  // Show active dispatches in a quick pick
  const showStatusCmd = vscode.commands.registerCommand(
    "dispatchMonitor.showStatus",
    () => {
      if (statusBar.activeCount === 0) {
        vscode.window.showInformationMessage(
          "Dispatch Monitor: No active dispatches"
        );
      } else {
        vscode.window.showInformationMessage(
          `Dispatch Monitor: ${statusBar.activeCount} active dispatch(es)`
        );
      }
    }
  );

  // Open a specific status file
  const openFileCmd = vscode.commands.registerCommand(
    "dispatchMonitor.openStatusFile",
    async (filePath?: string) => {
      if (!filePath) {
        // If called without argument, try to find any status file
        vscode.window.showInformationMessage(
          "Dispatch Monitor: No status file specified"
        );
        return;
      }
      try {
        const doc = await vscode.workspace.openTextDocument(
          vscode.Uri.file(filePath)
        );
        await vscode.window.showTextDocument(doc, {
          preview: true,
          preserveFocus: false,
        });
      } catch {
        vscode.window.showErrorMessage(
          `Dispatch Monitor: Cannot open ${filePath}`
        );
      }
    }
  );

  // --- Config change listener ---
  const configListener = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("dispatchMonitor")) {
      const newConfig = vscode.workspace.getConfiguration("dispatchMonitor");

      // Enabled toggle
      if (!newConfig.get<boolean>("enabled", true)) {
        watcher.stop();
        statusBar.dispose();
        return;
      }

      // Auto-hide delay
      const newDelay = newConfig.get<number>("autoHideDelay", 3000);
      statusBar.setAutoHideDelay(newDelay);

      // Brain dir change
      const newBrainDir = getConfiguredBrainDir();
      watcher.setBrainDir(newBrainDir);
    }
  });

  // Register disposables
  context.subscriptions.push(
    showStatusCmd,
    openFileCmd,
    configListener,
    { dispose: () => watcher.stop() },
    { dispose: () => statusBar.dispose() }
  );

  // Start watching
  watcher.start();

  // Log activation
  const outputChannel = vscode.window.createOutputChannel("Dispatch Monitor");
  outputChannel.appendLine(
    `Dispatch Monitor activated — watching ${brainDir}`
  );
  context.subscriptions.push(outputChannel);
}

export function deactivate(): void {
  // Cleanup handled by disposables registered in context.subscriptions
}
