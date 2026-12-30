import { once } from "node:events";
import { constants, createWriteStream } from "node:fs";
import { access } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { parseArgs } from "node:util";
import { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_TIMEOUT_MS } from "./limits.js";
import { McpServer } from "./server.js";
import { VERSION } from "./version.js";

/** Streams of the program. */
export interface CliStreams {
  /** Messages from the MCP client. */
  stdin: Readable;
  /** Answers to the MCP client, and nothing else while serving. */
  stdout: Writable;
  /** Error messages, and the audit log unless a file is given. */
  stderr: Writable;
}

const USAGE = `Usage: ts-mcp-make-targets [options] <Makefile> <allow-list>

Serves the targets named in the allow-list file (one per line) as MCP tools over stdio.

Options:
  --timeout-ms <n>        stop a target after n milliseconds (default ${DEFAULT_TIMEOUT_MS})
  --max-output-bytes <n>  return at most n bytes of output (default ${DEFAULT_MAX_OUTPUT_BYTES})
  --cwd <folder>          run make in this folder (default: the folder of the Makefile)
  --audit-log <file>      append the audit log to this file (default: standard error)
  --help                  show this help
  --version               show the version
`;

function parse(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      "timeout-ms": { type: "string" },
      "max-output-bytes": { type: "string" },
      cwd: { type: "string" },
      "audit-log": { type: "string" },
      help: { type: "boolean" },
      version: { type: "boolean" },
    },
  });
}

function parseLimit(name: string, value: string): number {
  if (!/^[0-9]{1,15}$/.test(value)) {
    throw new Error(`--${name} must be a whole number`);
  }
  return Number(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Opens the audit file before anything runs, so a wrong path is known at once. */
async function openAuditFile(path: string): Promise<Writable> {
  const file = createWriteStream(path, { flags: "a", mode: 0o600 });
  await once(file, "open");
  return file;
}

/**
 * Runs the program and returns its exit code: 0 when the client closed the connection, 1 when the
 * server could not start or failed, 2 for wrong arguments.
 *
 * @param args - Arguments without the program name.
 * @param signal - Stops the server, and the target it is running, when aborted.
 */
export async function run(
  args: string[],
  streams: CliStreams,
  signal?: AbortSignal,
): Promise<number> {
  const { stdin, stdout, stderr } = streams;
  const usageError = (message: string): number => {
    stderr.write(`ts-mcp-make-targets: ${message}\n\n${USAGE}`);
    return 2;
  };

  let auditFile: Writable | undefined;
  try {
    let parsed: ReturnType<typeof parse>;
    try {
      parsed = parse(args);
    } catch (error) {
      return usageError(messageOf(error));
    }
    const { values, positionals } = parsed;
    if (values.help) {
      stdout.write(USAGE);
      return 0;
    }
    if (values.version) {
      stdout.write(`${VERSION}\n`);
      return 0;
    }
    const [makefilePath, allowlistPath] = positionals;
    if (makefilePath === undefined || allowlistPath === undefined || positionals.length > 2) {
      return usageError("a Makefile and an allow-list file are needed");
    }

    const timeout = values["timeout-ms"];
    const maxOutput = values["max-output-bytes"];
    const auditPath = values["audit-log"];
    let limits: { timeoutMs?: number; maxOutputBytes?: number };
    try {
      limits = {
        ...(timeout === undefined ? {} : { timeoutMs: parseLimit("timeout-ms", timeout) }),
        ...(maxOutput === undefined
          ? {}
          : { maxOutputBytes: parseLimit("max-output-bytes", maxOutput) }),
      };
      new McpServer({ makefilePath, allowlistPath, ...limits });
    } catch (error) {
      return usageError(messageOf(error));
    }

    await access(makefilePath, constants.R_OK);
    auditFile = auditPath === undefined ? undefined : await openAuditFile(auditPath);
    const server = new McpServer({
      makefilePath,
      allowlistPath,
      auditStream: auditFile ?? stderr,
      ...limits,
      ...(values.cwd === undefined ? {} : { cwd: values.cwd }),
    });
    await server.start(stdin, stdout, signal === undefined ? {} : { signal });
    if (auditFile !== undefined) {
      auditFile.end();
      await finished(auditFile);
    }
    return 0;
  } catch (error) {
    auditFile?.destroy();
    stderr.write(`ts-mcp-make-targets: ${messageOf(error)}\n`);
    return 1;
  }
}
