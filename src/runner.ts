import { type ChildProcess, spawn } from "node:child_process";
import { dirname, resolve as resolvePath } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { McpMakeTargetError } from "./errors.js";
import { checkMaxOutputBytes, checkTimeoutMs } from "./limits.js";
import { truncateUtf8 } from "./text.js";

/**
 * Options for running a make target.
 */
export interface RunMakeTargetOptions {
  /** Path to the Makefile. A relative path is resolved against the current directory. */
  makefilePath: string;
  /** Target to run: letters, digits and `_ . / -`, at most 200 characters, no leading `-`. */
  target: string;
  /** Maximum execution time in milliseconds (default 2000). */
  timeoutMs?: number;
  /** Maximum number of output bytes to return (default 10000). */
  maxOutputBytes?: number;
  /** Working directory for make (default: the folder of the Makefile). */
  cwd?: string;
  /** Stops the target, with every process it started, when aborted. */
  signal?: AbortSignal;
}

/**
 * Result of a make run that ended by itself, whatever its exit code.
 */
export interface RunMakeTargetResult {
  /** Exit code of make; null when a signal ended it. */
  exitCode: number | null;
  /** stdout and stderr together, in the order they were read, at most `maxOutputBytes` bytes. */
  output: string;
  /** True when some output was left out to fit the limit. */
  truncated: boolean;
  /** Wall-clock duration in milliseconds. */
  durationMs: number;
}

const MAX_MAKEFILE_PATH_LENGTH = 4096;
const MAX_TARGET_LENGTH = 200;
const VALID_TARGET_PATTERN = /^[A-Za-z0-9_./-]+$/;

/** How long to wait for killed processes to disappear before answering anyway. */
const KILL_GRACE_MS = 5000;

/** Variables through which an outer make changes the behaviour of an inner one. */
const MAKE_VARIABLES = new Set(["MAKEFLAGS", "GNUMAKEFLAGS", "MFLAGS", "MAKELEVEL", "MAKEFILES"]);

function checkPath(path: string): string {
  if (path.length === 0 || path.length > MAX_MAKEFILE_PATH_LENGTH) {
    throw new McpMakeTargetError(
      "INVALID_MAKEFILE",
      `makefile path length must be 1-${MAX_MAKEFILE_PATH_LENGTH} characters`,
    );
  }
  return resolvePath(path);
}

function checkTarget(target: string): string {
  if (
    target.length > MAX_TARGET_LENGTH ||
    target.startsWith("-") ||
    !VALID_TARGET_PATTERN.test(target)
  ) {
    throw new McpMakeTargetError(
      "INVALID_TARGET",
      `target must match [A-Za-z0-9_.\\/-], must not start with '-' and length <= ${MAX_TARGET_LENGTH}`,
    );
  }
  return target;
}

function makeEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !MAKE_VARIABLES.has(name.toUpperCase())),
  );
}

/** Keeps the start of what a run prints, up to a number of bytes. */
class OutputBuffer {
  truncated = false;
  private text = "";
  private remaining: number;

  constructor(maxBytes: number) {
    this.remaining = maxBytes;
  }

  append(text: string): void {
    if (this.truncated) {
      return;
    }
    const kept = truncateUtf8(text, this.remaining);
    this.text += kept;
    this.remaining -= Buffer.byteLength(kept, "utf8");
    this.truncated = kept.length < text.length;
  }

  toString(): string {
    return this.text;
  }
}

/** Collects a stream; each stream has its own decoder so a split character is put together. */
function collect(stream: NodeJS.ReadableStream | null, output: OutputBuffer): () => void {
  const decoder = new StringDecoder("utf8");
  stream?.on("data", (chunk: Buffer) => output.append(decoder.write(chunk)));
  return () => output.append(decoder.end());
}

function killQuietly(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** Kills make and every process below it. */
function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  if (process.platform !== "win32") {
    // make leads its own process group, so a negative pid reaches all its children.
    killQuietly(-pid);
    return;
  }
  // taskkill /T walks the process tree.
  const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });
  killer.on("error", () => killQuietly(pid));
}

/**
 * Runs one make target with a time limit and an output limit.
 *
 * On a timeout or an abort, make and every process it started are killed, and the promise rejects
 * once they have closed their output (or after five seconds at most). On POSIX systems, processes
 * the target left in the background are killed as soon as make ends.
 *
 * @throws {McpMakeTargetError} `INVALID_MAKEFILE`, `INVALID_TARGET` or `INVALID_OPTION` for bad
 * options, `MAKE_EXECUTION_FAILED` when make cannot be started, `TIMEOUT` when it takes too long
 * and `CANCELLED` when `signal` is aborted. A target that fails is a result, not an error.
 */
export async function runMakeTarget(options: RunMakeTargetOptions): Promise<RunMakeTargetResult> {
  const timeoutMs = checkTimeoutMs(options.timeoutMs);
  const maxOutputBytes = checkMaxOutputBytes(options.maxOutputBytes);
  const makefilePath = checkPath(options.makefilePath);
  const target = checkTarget(options.target);
  const { signal } = options;
  if (signal?.aborted) {
    throw new McpMakeTargetError("CANCELLED", `target '${target}' was cancelled`);
  }

  return new Promise<RunMakeTargetResult>((resolve, reject) => {
    const startTime = performance.now();
    const elapsed = (): number => Math.round(performance.now() - startTime);
    // `--` ends the options of make, so the target can never be read as one.
    const child = spawn("make", ["-f", makefilePath, "--", target], {
      cwd: options.cwd ?? dirname(makefilePath),
      env: makeEnvironment(),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const output = new OutputBuffer(maxOutputBytes);
    const flushStdout = collect(child.stdout, output);
    const flushStderr = collect(child.stderr, output);

    let failure: McpMakeTargetError | undefined;
    let graceTimer: NodeJS.Timeout | undefined;

    const finish = (exitCode: number | null): void => {
      clearTimeout(timer);
      clearTimeout(graceTimer);
      signal?.removeEventListener("abort", onAbort);
      if (failure !== undefined) {
        reject(failure);
        return;
      }
      flushStdout();
      flushStderr();
      resolve({
        exitCode,
        output: output.toString(),
        truncated: output.truncated,
        durationMs: elapsed(),
      });
    };

    const stop = (code: "TIMEOUT" | "CANCELLED", message: string): void => {
      if (failure !== undefined) {
        return;
      }
      failure = new McpMakeTargetError(code, message, { durationMs: elapsed() });
      killProcessTree(child);
      graceTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(null);
      }, KILL_GRACE_MS);
    };
    const onAbort = (): void => stop("CANCELLED", `target '${target}' was cancelled`);
    const timer = setTimeout(
      () => stop("TIMEOUT", `target '${target}' timed out after ${timeoutMs}ms`),
      timeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (error) => {
      failure ??= new McpMakeTargetError(
        "MAKE_EXECUTION_FAILED",
        `failed to start make: ${error.message}`,
      );
      finish(null);
    });
    child.on("exit", () => {
      if (process.platform !== "win32") {
        killProcessTree(child);
      }
    });
    child.on("close", finish);
  });
}
