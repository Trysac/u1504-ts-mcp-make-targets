import { readFileSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, type Writable } from "node:stream";
import type { AuditEntry, McpServer } from "../src/index.js";

/** Creates an empty temporary folder; the path has no symbolic links. */
export async function createFolder(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "mcp-make-")));
}

/** Deletes a folder; Windows may hold it for a moment after a process in it ends. */
export async function removeFolder(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

/** Writes a file in the folder and returns its path. */
export async function writeIn(folder: string, name: string, content: string): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, content);
  return path;
}

/**
 * Writes the Makefile used by most tests. Its recipes run Node.js scripts, so they work the same
 * with any shell.
 */
export async function writeMakefile(folder: string): Promise<string> {
  await writeIn(folder, "big.mjs", 'process.stdout.write("x".repeat(100_000));\n');
  await writeIn(folder, "wait.mjs", "setInterval(() => {}, 1000);\n");
  await writeIn(
    folder,
    "slow.mjs",
    [
      'import { spawn } from "node:child_process";',
      'import { writeFileSync } from "node:fs";',
      'const child = spawn(process.execPath, ["wait.mjs"], { stdio: "inherit" });',
      'writeFileSync("slow.pids", process.pid + " " + child.pid + "\\n");',
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  return writeIn(
    folder,
    "Makefile",
    [
      ".PHONY: build test big slow fail deploy",
      "build:",
      "\t@echo building",
      "test:",
      "\t@echo testing",
      "big:",
      "\t@node big.mjs",
      "slow:",
      "\t@node slow.mjs",
      "fail:",
      "\t@node -p missing",
      "deploy:",
      "\t@echo deployed> deployed.txt",
      "",
    ].join("\n"),
  );
}

/** Polls until `probe` returns something other than undefined, or fails after ten seconds. */
export async function waitFor<T>(what: string, probe: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Process ids of the running `slow` target: the recipe and its child. */
export function slowPids(folder: string): Promise<number[]> {
  return waitFor("the slow target", () => {
    try {
      const text = readFileSync(join(folder, "slow.pids"), "utf8");
      return text.endsWith("\n") ? text.trim().split(" ").map(Number) : undefined;
    } catch {
      return undefined;
    }
  });
}

/**
 * Tells whether a process is running. A killed process whose parent died too may stay as a zombie
 * when nothing reaps it; it counts as ended.
 */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2)[0];
    return state !== "Z" && state !== "X";
  } catch {
    // There is no /proc on this system: the signal is the only answer.
    return true;
  }
}

/** Waits until none of the processes is running. */
export async function waitUntilEnded(pids: number[]): Promise<void> {
  await waitFor(`processes ${pids.join(", ")} to end`, () =>
    pids.some(isRunning) ? undefined : true,
  );
}

/** Keeps in memory what is written to a stream. */
export class Sink {
  readonly stream = new PassThrough();
  private text = "";

  constructor() {
    this.stream.setEncoding("utf8");
    this.stream.on("data", (chunk: string) => {
      this.text += chunk;
    });
  }

  toString(): string {
    return this.text;
  }

  /** Every complete line, parsed as JSON. */
  json<T>(): T[] {
    return this.text
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line) as T);
  }
}

/** Answer as the client reads it. */
export interface Answer {
  jsonrpc: string;
  id: string | number | null;
  result?: {
    content?: { type: string; text: string }[];
    isError?: boolean;
    tools?: { name: string }[];
    protocolVersion?: string;
    serverInfo?: { name: string; version: string };
  };
  error?: { code: number; message: string };
}

/** Text of the answer to a call. */
export function textOf(answer: Answer): string {
  return answer.result?.content?.[0]?.text ?? "";
}

/** MCP client that talks to a server through streams in memory. */
export class MemoryClient {
  readonly input = new PassThrough();
  readonly output = new Sink();
  /** Settles when the server ends. */
  readonly served: Promise<void>;
  private nextId = 1;

  constructor(server: McpServer, signal?: AbortSignal) {
    this.served = server.start(this.input, this.output.stream, signal ? { signal } : {});
    // Tests that expect a failure await `served` themselves.
    this.served.catch(() => {});
  }

  answers(): Answer[] {
    return this.output.json<Answer>();
  }

  sendLine(line: string): void {
    this.input.write(`${line}\n`);
  }

  notify(method: string, params?: unknown): void {
    this.sendLine(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  /** Sends a request and returns its id without waiting for the answer. */
  send(method: string, params?: unknown): number {
    const id = this.nextId++;
    this.sendLine(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return id;
  }

  answerTo(id: string | number): Promise<Answer> {
    return waitFor(`the answer to ${id}`, () => this.answers().find((one) => one.id === id));
  }

  request(method: string, params?: unknown): Promise<Answer> {
    return this.answerTo(this.send(method, params));
  }

  call(name: string): Promise<Answer> {
    return this.request("tools/call", { name });
  }

  /** Closes the connection and waits for the server to end. */
  async close(): Promise<void> {
    this.input.end();
    await this.served;
  }
}

/** Reads the entries of an audit file. */
export async function readAudit(path: string): Promise<AuditEntry[]> {
  const lines = (await readFile(path, "utf8")).split("\n").slice(0, -1);
  return lines.map((line) => JSON.parse(line) as AuditEntry);
}

/** Makes every write to a stream fail, as a full disk would. */
export function breakStream(stream: Writable): void {
  stream._write = (_chunk, _encoding, callback) => callback(new Error("no space left"));
}
