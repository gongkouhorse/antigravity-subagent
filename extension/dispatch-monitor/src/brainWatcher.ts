import * as fs from "fs";
import * as path from "path";
import { EventEmitter } from "events";
import { parseStatusFile, isStatusFile } from "./statusParser.js";
import type { SubagentStatus } from "./types.js";

/**
 * Watches the brain directory for subagent_status*.txt changes.
 *
 * Directory structure:
 *   brainDir/
 *     <conversation-id-1>/
 *       subagent_status.txt
 *       subagent_status_research.txt
 *     <conversation-id-2>/
 *       subagent_status_diagnosis.txt
 *
 * Strategy:
 *   1. Watch brainDir for new/removed session directories
 *   2. Watch each session directory for status file changes
 *   3. On status file change, parse and emit 'status' event
 *
 * Uses fs.watchFile (polling) instead of fs.watch for WSL compatibility.
 * fs.watch on WSL cross-filesystem boundaries (Linux ↔ Windows) is unreliable.
 * Polling at 1s interval is acceptable since status files update every 3s (POLL_INTERVAL).
 */
export class BrainWatcher extends EventEmitter {
  private brainDir: string;
  private sessionWatchers = new Map<string, fs.FSWatcher>();
  private brainDirWatcher: fs.FSWatcher | null = null;
  private statusPollers = new Set<string>();
  private disposed = false;

  /** Polling interval for status file checks (ms) */
  private static readonly POLL_INTERVAL = 1000;

  /** Max age before a status file is considered stale and ignored (ms) */
  private static readonly STALE_THRESHOLD = 300_000; // 5 minutes

  constructor(brainDir: string) {
    super();
    this.brainDir = brainDir;
  }

  /**
   * Start watching. Scans existing sessions and sets up watchers.
   */
  start(): void {
    if (this.disposed) {
      return;
    }

    // Ensure brain dir exists
    if (!fs.existsSync(this.brainDir)) {
      // Brain dir doesn't exist yet — watch parent for its creation
      this.watchForBrainDir();
      return;
    }

    this.scanSessions();
    this.watchBrainDir();
  }

  /**
   * Stop all watchers and clean up.
   */
  stop(): void {
    this.disposed = true;

    if (this.brainDirWatcher) {
      this.brainDirWatcher.close();
      this.brainDirWatcher = null;
    }

    for (const watcher of this.sessionWatchers.values()) {
      watcher.close();
    }
    this.sessionWatchers.clear();

    for (const filePath of this.statusPollers) {
      fs.unwatchFile(filePath);
    }
    this.statusPollers.clear();
  }

  /**
   * Update the brain directory path (e.g. on config change).
   */
  setBrainDir(newDir: string): void {
    this.stop();
    this.brainDir = newDir;
    this.disposed = false;
    this.start();
  }

  /** Watch for the brain directory itself to be created */
  private watchForBrainDir(): void {
    const parentDir = path.dirname(this.brainDir);
    if (!fs.existsSync(parentDir)) {
      // Parent doesn't exist either; check periodically
      const interval = setInterval(() => {
        if (this.disposed) {
          clearInterval(interval);
          return;
        }
        if (fs.existsSync(this.brainDir)) {
          clearInterval(interval);
          this.scanSessions();
          this.watchBrainDir();
        }
      }, 5000);
      return;
    }

    try {
      const watcher = fs.watch(parentDir, (eventType, filename) => {
        if (
          filename &&
          path.join(parentDir, filename) === this.brainDir &&
          fs.existsSync(this.brainDir)
        ) {
          watcher.close();
          this.scanSessions();
          this.watchBrainDir();
        }
      });
    } catch {
      // Fallback: poll
      const interval = setInterval(() => {
        if (this.disposed) {
          clearInterval(interval);
          return;
        }
        if (fs.existsSync(this.brainDir)) {
          clearInterval(interval);
          this.scanSessions();
          this.watchBrainDir();
        }
      }, 5000);
    }
  }

  /** Watch brain dir for new session directories */
  private watchBrainDir(): void {
    if (this.disposed) {
      return;
    }

    try {
      this.brainDirWatcher = fs.watch(
        this.brainDir,
        { persistent: false },
        (_eventType, filename) => {
          if (!filename || this.disposed) {
            return;
          }
          const sessionDir = path.join(this.brainDir, filename);
          if (
            fs.existsSync(sessionDir) &&
            fs.statSync(sessionDir).isDirectory() &&
            !this.sessionWatchers.has(sessionDir)
          ) {
            this.watchSession(sessionDir);
          }
        }
      );

      this.brainDirWatcher.on("error", () => {
        // Silently handle — directory might have been removed
      });
    } catch {
      // fs.watch not supported; fall back to periodic scan
      const interval = setInterval(() => {
        if (this.disposed) {
          clearInterval(interval);
          return;
        }
        this.scanSessions();
      }, 10000);
    }
  }

  /** Scan existing session directories */
  private scanSessions(): void {
    if (this.disposed) {
      return;
    }

    try {
      const entries = fs.readdirSync(this.brainDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const sessionDir = path.join(this.brainDir, entry.name);
          if (!this.sessionWatchers.has(sessionDir)) {
            this.watchSession(sessionDir);
          }
        }
      }
    } catch {
      // brainDir might not be readable
    }
  }

  /** Watch a single session directory for status file changes */
  private watchSession(sessionDir: string): void {
    if (this.disposed || this.sessionWatchers.has(sessionDir)) {
      return;
    }

    // Scan for existing status files
    try {
      const files = fs.readdirSync(sessionDir);
      for (const file of files) {
        if (isStatusFile(file)) {
          this.watchStatusFile(path.join(sessionDir, file));
        }
      }
    } catch {
      return;
    }

    // Watch for new status files in this session
    try {
      const watcher = fs.watch(
        sessionDir,
        { persistent: false },
        (_eventType, filename) => {
          if (!filename || this.disposed) {
            return;
          }
          if (isStatusFile(filename)) {
            const statusPath = path.join(sessionDir, filename);
            if (!this.statusPollers.has(statusPath)) {
              this.watchStatusFile(statusPath);
            }
          }
        }
      );

      watcher.on("error", () => {
        // Session dir removed — clean up directory watcher + all file pollers
        this.sessionWatchers.delete(sessionDir);
        for (const filePath of this.statusPollers) {
          if (filePath.startsWith(sessionDir + path.sep)) {
            fs.unwatchFile(filePath);
            this.statusPollers.delete(filePath);
          }
        }
      });

      this.sessionWatchers.set(sessionDir, watcher);
    } catch {
      // Can't watch this session dir
    }
  }

  /**
   * Watch a specific status file using fs.watchFile (polling).
   * Polling is used because fs.watch is unreliable on WSL for file-level
   * changes, especially when the file is atomically rewritten (cat > file).
   */
  private watchStatusFile(filePath: string): void {
    if (this.disposed || this.statusPollers.has(filePath)) {
      return;
    }

    // Read initial state
    this.readAndEmit(filePath);

    // Poll for changes
    fs.watchFile(
      filePath,
      { interval: BrainWatcher.POLL_INTERVAL, persistent: false },
      (curr, prev) => {
        if (this.disposed) {
          fs.unwatchFile(filePath);
          return;
        }
        // File was modified (mtime changed) or size changed
        if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size) {
          this.readAndEmit(filePath);
        }
      }
    );

    this.statusPollers.add(filePath);
  }

  /** Read a status file and emit parsed status */
  private readAndEmit(filePath: string): void {
    try {
      const content = fs.readFileSync(filePath, "utf-8");
      if (!content.trim()) {
        return;
      }
      const status = parseStatusFile(content, filePath);
      if (!status) {
        return;
      }

      // Skip stale status files (e.g. from old sessions)
      if (status.lastEventTime) {
        const eventTime = new Date(status.lastEventTime).getTime();
        if (
          !isNaN(eventTime) &&
          Date.now() - eventTime > BrainWatcher.STALE_THRESHOLD
        ) {
          return;
        }
      }

      this.emit("status", status);

      // Release poller on terminal states — no further updates expected
      if (status.status === "done" || status.status === "failed") {
        fs.unwatchFile(filePath);
        this.statusPollers.delete(filePath);
      }
    } catch {
      // File might be mid-write or removed
    }
  }
}
