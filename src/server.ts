import { createReadStream } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { DEFAULT_ALLOWLIST_LIMITS, parseAllowList } from "./allowlist.js";
import { type AuditEntry, AuditLogger } from "./audit.js";
import { McpMakeTargetError } from "./errors.js";
import { checkMaxOutputBytes, checkTimeoutMs } from "./limits.js";
import { type InputLine, readLines } from "./lines.js";
import { type RunMakeTargetResult, runMakeTarget } from "./runner.js";
import { truncateUtf8 } from "./text.js";
import { VERSION } from "./version.js";

/**
 * Options for constructing a {@link McpServer}.
 */
export interface McpServerOptions {
  /** Path to the Makefile the server is allowed to run. */
  makefilePath: string;
  /** Path to the allow-list file (one allowed target per line). */
  allowlistPath: string;
  /** Stream for the audit log, one JSON line per call. Without it nothing is recorded. */
  auditStream?: Writable;
  /** Maximum time of each make run in milliseconds (default 2000). */
  timeoutMs?: number;
  /** Maximum number of bytes of text returned for each call (default 10000). */
  maxOutputBytes?: number;
  /** Working directory for make (default: the folder of the Makefile). */
  cwd?: string;
}

/** Identifier of a JSON-RPC request. */
export type RequestId = string | number;

/** JSON-RPC response written by the server. */
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  /** Identifier of the request; null when it could not be read. */
  id: RequestId | null;
  /** Result of a request that was served. */
  result?: unknown;
  /** Error of a request that was not. */
  error?: { code: number; message: string };
}

/** MCP tool that runs one allowed target. */
export interface Tool {
  /** Name of the target. */
  name: string;
  /** What the tool does. */
  description: string;
  /** JSON Schema of the arguments: none are accepted. */
  inputSchema: {
    type: "object";
    properties: Record<string, never>;
    additionalProperties: false;
  };
}

type JsonObject = Record<string, unknown>;

/** Protocol versions this server can speak, the newest last. */
const PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const LATEST_PROTOCOL_VERSION = "2025-11-25";

/** Maximum size in bytes of a single incoming JSON-RPC message line (1 MiB). */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

/** Calls that may wait for their turn, the running one included. */
const MAX_PENDING_CALLS = 100;

const TRUNCATION_MARKER = "\n[truncated]";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const SERVER_ERROR = -32000;

/** Abort reason that tells a server stop from a cancellation asked by the client. */
const STOPPING = Symbol("server stopping");

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === "string" || typeof value === "number";
}

function errorResponse(id: RequestId | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function resultResponse(id: RequestId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

/** Text returned to the client: with its marker, it never goes over the limit. */
function limitText(result: RunMakeTargetResult, maxBytes: number): string {
  const room = maxBytes - Buffer.byteLength(TRUNCATION_MARKER, "utf8");
  if (!result.truncated || room < 0) {
    return result.output;
  }
  return truncateUtf8(result.output, room) + TRUNCATION_MARKER;
}

/**
 * Stdio MCP server that exposes allow-listed Makefile targets, one tool for each target.
 *
 * Calls run one at a time, in the order they arrive; other requests are answered meanwhile. Every
 * call, run or rejected, writes one JSON line to the audit stream. When that line cannot be
 * written, the call returns an error and the server runs nothing more.
 */
export class McpServer {
  private readonly options: McpServerOptions;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly auditLogger: AuditLogger | undefined;
  private readonly pending = new Map<RequestId, AbortController>();
  private allowedTargets: ReadonlySet<string> = new Set();
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  /** @throws {McpMakeTargetError} `INVALID_OPTION` when a limit is out of range. */
  constructor(options: McpServerOptions) {
    this.options = options;
    this.timeoutMs = checkTimeoutMs(options.timeoutMs);
    this.maxOutputBytes = checkMaxOutputBytes(options.maxOutputBytes);
    this.auditLogger = options.auditStream && new AuditLogger(options.auditStream);
  }

  /**
   * Reads the allow-list file. {@link McpServer.start} does it too.
   *
   * @throws {McpMakeTargetError} `INVALID_ALLOWLIST` when its content is not valid.
   */
  async loadAllowList(): Promise<void> {
    const { maxTotalBytes } = DEFAULT_ALLOWLIST_LIMITS;
    // `end` is inclusive: one byte over the limit is enough for the parser to refuse the file.
    const file = createReadStream(this.options.allowlistPath, { end: maxTotalBytes });
    const chunks: Buffer[] = [];
    for await (const chunk of file) {
      chunks.push(chunk as Buffer);
    }
    this.allowedTargets = parseAllowList(Buffer.concat(chunks).toString("utf8"));
  }

  /**
   * Returns the MCP tools, one per allowed target, sorted by name.
   */
  listTools(): Tool[] {
    return [...this.allowedTargets].sort().map((target) => ({
      name: target,
      description: `Run make target '${target}'`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    }));
  }

  /**
   * Handles one JSON-RPC message.
   *
   * Returns null when there is nothing to answer: for a notification, for a response and for a
   * call the client cancelled.
   *
   * @throws {McpMakeTargetError} `PROTOCOL_ERROR` when the message is not valid JSON-RPC.
   */
  async handleMessage(message: unknown): Promise<JsonRpcResponse | null> {
    if (!isObject(message) || message.jsonrpc !== "2.0") {
      throw new McpMakeTargetError("PROTOCOL_ERROR", "invalid JSON-RPC message");
    }
    const { id, method } = message;
    if (method === undefined && ("result" in message || "error" in message)) {
      return null;
    }
    if (typeof method !== "string") {
      throw new McpMakeTargetError("PROTOCOL_ERROR", "missing method");
    }
    const params = isObject(message.params) ? message.params : {};
    if (!("id" in message)) {
      await this.handleNotification(method, params);
      return null;
    }
    if (!isRequestId(id)) {
      throw new McpMakeTargetError("PROTOCOL_ERROR", "id must be a string or a number");
    }

    switch (method) {
      case "initialize":
        return resultResponse(id, {
          protocolVersion:
            PROTOCOL_VERSIONS.find((version) => version === params.protocolVersion) ??
            LATEST_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "ts-mcp-make-targets", version: VERSION },
        });
      case "ping":
        return resultResponse(id, {});
      case "tools/list":
        return resultResponse(id, { tools: this.listTools() });
      case "tools/call":
        return this.handleToolsCall(id, params);
      default:
        return errorResponse(id, METHOD_NOT_FOUND, `method not found: ${method.slice(0, 200)}`);
    }
  }

  /**
   * Serves newline-delimited JSON-RPC messages until `input` ends, then waits for the calls that
   * are still pending.
   *
   * When `signal` is aborted or `output` fails, the running target is killed, the waiting calls
   * are dropped and the promise resolves. Messages over {@link MAX_MESSAGE_BYTES} are refused
   * without being held in memory.
   *
   * @throws {McpMakeTargetError} `INVALID_ALLOWLIST` when the allow-list is not valid.
   */
  async start(
    input: Readable,
    output: Writable,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    await this.loadAllowList();

    const { signal } = options;
    const answering = new Set<Promise<void>>();
    let closed = false;
    let wake: (() => void) | undefined;
    const close = (): void => {
      closed = true;
      wake?.();
      void this.stop();
      input.destroy();
    };
    const drained = (): Promise<void> =>
      new Promise((resolve) => {
        wake = resolve;
        output.once("drain", resolve);
      });
    const answer = async (line: InputLine): Promise<void> => {
      const response = await this.handleLine(line);
      if (response !== null && !output.destroyed) {
        output.write(`${JSON.stringify(response)}\n`);
      }
    };

    output.on("error", close);
    signal?.addEventListener("abort", close, { once: true });
    if (signal?.aborted) {
      close();
    }
    try {
      for await (const line of readLines(input, MAX_MESSAGE_BYTES)) {
        const task = answer(line).finally(() => answering.delete(task));
        answering.add(task);
        // A client that sends without reading its answers must not fill the memory.
        if (output.writableNeedDrain && !closed) {
          await drained();
        }
      }
    } catch (error) {
      if (!closed) {
        await this.stop();
        throw error;
      }
    } finally {
      await Promise.all(answering);
      signal?.removeEventListener("abort", close);
    }
  }

  /**
   * Kills the running target, drops the calls that wait and refuses new ones. Resolves when the
   * target has ended.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const controller of this.pending.values()) {
      controller.abort(STOPPING);
    }
    await this.queue;
  }

  private async handleLine(line: InputLine): Promise<JsonRpcResponse | null> {
    if ("tooLarge" in line) {
      return errorResponse(null, INVALID_REQUEST, "message too large");
    }
    if (line.text.trim() === "") {
      return null;
    }
    let message: unknown;
    try {
      message = JSON.parse(line.text);
    } catch {
      return errorResponse(null, PARSE_ERROR, "parse error");
    }
    try {
      return await this.handleMessage(message);
    } catch {
      const id = isObject(message) && isRequestId(message.id) ? message.id : null;
      return errorResponse(id, INVALID_REQUEST, "invalid request");
    }
  }

  private async handleNotification(method: string, params: JsonObject): Promise<void> {
    if (method === "notifications/cancelled" && isRequestId(params.requestId)) {
      this.pending.get(params.requestId)?.abort();
    } else if (method === "tools/call") {
      // Nobody would get the result, so the target is not run; the attempt is still recorded.
      const target = typeof params.name === "string" ? params.name : "";
      await this.audit({
        target,
        allowed: this.allowedTargets.has(target),
        status: "rejected",
        errorCode: "PROTOCOL_ERROR",
      });
    }
  }

  private async handleToolsCall(
    id: RequestId,
    params: JsonObject,
  ): Promise<JsonRpcResponse | null> {
    const target = typeof params.name === "string" ? params.name : "";
    const reject = async (
      errorCode: string,
      code: number,
      message: string,
    ): Promise<JsonRpcResponse> => {
      const allowed = this.allowedTargets.has(target);
      const recorded = await this.audit({ target, allowed, status: "rejected", errorCode });
      return errorResponse(id, code, recorded ? message : "the audit log cannot be written");
    };

    if (target === "") {
      return reject("PROTOCOL_ERROR", INVALID_PARAMS, "missing target name");
    }
    if (!this.allowedTargets.has(target)) {
      return reject("TARGET_NOT_ALLOWED", INVALID_PARAMS, "target not allowed");
    }
    const { arguments: args = {} } = params;
    if (!isObject(args) || Object.keys(args).length > 0) {
      return reject("INVALID_ARGUMENTS", INVALID_PARAMS, "targets take no arguments");
    }
    if (this.pending.has(id)) {
      return reject("PROTOCOL_ERROR", INVALID_REQUEST, "a call with this id is still pending");
    }
    if (this.pending.size >= MAX_PENDING_CALLS) {
      return reject("TOO_MANY_CALLS", SERVER_ERROR, "too many pending calls");
    }
    if (this.stopped) {
      return reject("CANCELLED", SERVER_ERROR, "server stopping");
    }

    const controller = new AbortController();
    this.pending.set(id, controller);
    const run = this.queue.then(() => this.callTarget(id, target, controller.signal));
    this.queue = run;
    try {
      return await run;
    } finally {
      this.pending.delete(id);
    }
  }

  /** Runs one target and records it. Never rejects, so the queue goes on. */
  private async callTarget(
    id: RequestId,
    target: string,
    signal: AbortSignal,
  ): Promise<JsonRpcResponse | null> {
    if (this.auditLogger?.failed) {
      return errorResponse(id, SERVER_ERROR, "the audit log cannot be written");
    }
    let entry: Omit<AuditEntry, "timestamp">;
    let response: JsonRpcResponse | null;
    try {
      const { makefilePath, cwd } = this.options;
      const result = await runMakeTarget({
        makefilePath,
        target,
        timeoutMs: this.timeoutMs,
        maxOutputBytes: this.maxOutputBytes,
        signal,
        ...(cwd === undefined ? {} : { cwd }),
      });
      const text = limitText(result, this.maxOutputBytes);
      const succeeded = result.exitCode === 0;
      entry = {
        target,
        allowed: true,
        status: succeeded ? "success" : "error",
        durationMs: result.durationMs,
        exitCode: result.exitCode,
        truncated: result.truncated,
        outputBytes: Buffer.byteLength(text, "utf8"),
        ...(succeeded ? {} : { errorCode: "MAKE_EXECUTION_FAILED" }),
      };
      response = resultResponse(id, { content: [{ type: "text", text }], isError: !succeeded });
    } catch (error) {
      ({ entry, response } = this.describeFailure(id, target, signal, error));
    }
    return (await this.audit(entry))
      ? response
      : errorResponse(id, SERVER_ERROR, "the audit log cannot be written");
  }

  private describeFailure(
    id: RequestId,
    target: string,
    signal: AbortSignal,
    error: unknown,
  ): { entry: Omit<AuditEntry, "timestamp">; response: JsonRpcResponse | null } {
    const code = error instanceof McpMakeTargetError ? error.code : "MAKE_EXECUTION_FAILED";
    const durationMs = error instanceof McpMakeTargetError ? error.details?.durationMs : undefined;
    const entry = {
      target,
      allowed: true,
      errorCode: code,
      ...(typeof durationMs === "number" ? { durationMs } : {}),
    };
    if (code === "CANCELLED") {
      const response =
        signal.reason === STOPPING ? errorResponse(id, SERVER_ERROR, "server stopping") : null;
      return { entry: { ...entry, status: "cancelled" }, response };
    }
    if (code === "TIMEOUT") {
      const response = errorResponse(id, SERVER_ERROR, `target '${target}' timed out`);
      return { entry: { ...entry, status: "timeout" }, response };
    }
    const message = error instanceof Error ? error.message : "make could not be run";
    return {
      entry: { ...entry, status: "error" },
      response: errorResponse(id, SERVER_ERROR, message),
    };
  }

  /** Writes one audit line. Returns false when it could not be written. */
  private async audit(entry: Omit<AuditEntry, "timestamp">): Promise<boolean> {
    try {
      await this.auditLogger?.log({ timestamp: new Date().toISOString(), ...entry });
      return true;
    } catch {
      return false;
    }
  }
}
