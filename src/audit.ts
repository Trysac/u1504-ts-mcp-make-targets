import type { Writable } from "node:stream";

/**
 * Outcome of one tool call.
 */
export type AuditStatus = "success" | "rejected" | "timeout" | "cancelled" | "error";

/**
 * Audit entry, written as one JSON line per tool call.
 */
export interface AuditEntry {
  /** ISO-8601 time at which the call ended. */
  timestamp: string;
  /** Target that was asked for, cut to 200 characters; empty when the call named none. */
  target: string;
  /** Whether the target is in the allow-list. */
  allowed: boolean;
  /** Outcome of the call. */
  status: AuditStatus;
  /** Duration of the make run in milliseconds; absent when make was not run. */
  durationMs?: number;
  /** Exit code of make, when it ended by itself (null when a signal ended it). */
  exitCode?: number | null;
  /** Whether some output was left out to fit the limit. */
  truncated?: boolean;
  /** Bytes of text returned to the client. */
  outputBytes?: number;
  /** Reason when the call did not succeed (`TIMEOUT`, `TARGET_NOT_ALLOWED`, ...). */
  errorCode?: string;
}

/**
 * Writes audit entries to a stream as JSON lines.
 */
export class AuditLogger {
  private readonly stream: Writable;
  private broken = false;

  constructor(stream: Writable) {
    this.stream = stream;
    // Without a listener, a full disk would end the process with children still running.
    stream.on("error", () => {
      this.broken = true;
    });
  }

  /** True once a write has failed: later calls can no longer be recorded. */
  get failed(): boolean {
    return this.broken;
  }

  /**
   * Writes one entry as a JSON line. The promise rejects when the stream does not accept it.
   */
  log(entry: AuditEntry): Promise<void> {
    const line = `${JSON.stringify({ ...entry, target: entry.target.slice(0, 200) })}\n`;
    return new Promise((resolve, reject) => {
      this.stream.write(line, (error) => {
        if (error) {
          this.broken = true;
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }
}
