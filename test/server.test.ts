import { existsSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AuditEntry,
  MAX_MESSAGE_BYTES,
  McpServer,
  type McpServerOptions,
} from "../src/index.js";
import {
  breakStream,
  createFolder,
  MemoryClient,
  removeFolder,
  Sink,
  slowPids,
  textOf,
  waitFor,
  waitUntilEnded,
  writeIn,
  writeMakefile,
} from "./helpers.js";

let folder: string;
let audit: Sink;
let client: MemoryClient | undefined;

beforeEach(async () => {
  folder = await createFolder();
  await writeMakefile(folder);
  // `deploy` is in the Makefile and not here.
  await writeIn(folder, "targets.txt", "# allowed\ntest\nbuild\nbig\nslow\nfail\n");
  audit = new Sink();
});

afterEach(async () => {
  client?.input.end();
  await client?.served.catch(() => {});
  client = undefined;
  await removeFolder(folder);
});

function createServer(options: Partial<McpServerOptions> = {}): McpServer {
  return new McpServer({
    makefilePath: join(folder, "Makefile"),
    allowlistPath: join(folder, "targets.txt"),
    auditStream: audit.stream,
    timeoutMs: 20_000,
    ...options,
  });
}

function connect(options: Partial<McpServerOptions> = {}, signal?: AbortSignal): MemoryClient {
  client = new MemoryClient(createServer(options), signal);
  return client;
}

function auditEntries(): AuditEntry[] {
  return audit.json<AuditEntry>();
}

describe("requests", { timeout: 60_000 }, () => {
  it("lists only the allowed targets", async () => {
    const { result } = await connect().request("tools/list");

    expect(result?.tools).toEqual(
      ["big", "build", "fail", "slow", "test"].map((name) => ({
        name,
        description: `Run make target '${name}'`,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      })),
    );
  });

  it.each([
    ["2024-11-05", "2024-11-05"],
    ["2025-06-18", "2025-06-18"],
    ["1999-01-01", "2025-11-25"],
  ])("answers a client that asks for version %s with %s", async (asked, answered) => {
    const { result } = await connect().request("initialize", {
      protocolVersion: asked,
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });

    expect(result).toMatchObject({
      protocolVersion: answered,
      capabilities: { tools: {} },
      serverInfo: { name: "ts-mcp-make-targets" },
    });
  });

  it("answers ping, also while a target is running", async () => {
    const mcp = connect();
    mcp.send("tools/call", { name: "slow" });
    await slowPids(folder);

    expect((await mcp.request("ping")).result).toEqual({});
    expect(mcp.answers()).toHaveLength(1);

    mcp.notify("notifications/cancelled", { requestId: 1 });
  });

  it("refuses a method it does not know", async () => {
    expect((await connect().request("resources/list")).error).toEqual({
      code: -32601,
      message: "method not found: resources/list",
    });
  });

  it("does not answer notifications, responses or empty lines", async () => {
    const mcp = connect();
    mcp.notify("notifications/initialized");
    mcp.notify("ping");
    mcp.sendLine('{"jsonrpc":"2.0","id":9,"result":{}}');
    mcp.sendLine("");
    await mcp.request("ping");
    await mcp.close();

    expect(mcp.answers()).toHaveLength(1);
  });

  it.each([
    ["{", null, -32700, "parse error"],
    ["[]", null, -32600, "invalid request"],
    ['{"id":7,"method":"ping"}', 7, -32600, "invalid request"],
    ['{"jsonrpc":"2.0","id":7}', 7, -32600, "invalid request"],
    ['{"jsonrpc":"2.0","id":null,"method":"ping"}', null, -32600, "invalid request"],
  ])("refuses the message %s", async (line, id, code, message) => {
    const mcp = connect();
    mcp.sendLine(line);
    await mcp.close();

    expect(mcp.answers()).toEqual([{ jsonrpc: "2.0", id, error: { code, message } }]);
  });

  it("refuses a message over the limit and serves the next one", async () => {
    const mcp = connect();
    mcp.sendLine("x".repeat(MAX_MESSAGE_BYTES + 1));

    expect((await mcp.request("ping")).result).toEqual({});
    expect(mcp.answers()[0]?.error).toEqual({ code: -32600, message: "message too large" });
  });
});

describe("tools/call", { timeout: 60_000 }, () => {
  it("runs an allowed target and returns its output", async () => {
    const answer = await connect().call("build");

    expect(textOf(answer).trim()).toBe("building");
    expect(answer.result?.isError).toBe(false);
  });

  it("returns the output of a failed target as a tool error", async () => {
    const answer = await connect().call("fail");

    expect(answer.result?.isError).toBe(true);
    expect(textOf(answer)).toContain("missing is not defined");
    expect(auditEntries()[0]).toMatchObject({
      status: "error",
      exitCode: 2,
      errorCode: "MAKE_EXECUTION_FAILED",
    });
  });

  it("refuses a target of the Makefile that is not in the list, without running it", async () => {
    const answer = await connect().call("deploy");

    expect(answer.error).toEqual({ code: -32602, message: "target not allowed" });
    expect(existsSync(join(folder, "deployed.txt"))).toBe(false);
  });

  it("cuts an output of 100000 bytes to 10000 with the mark 'truncated'", async () => {
    const text = textOf(await connect().call("big"));

    expect(Buffer.byteLength(text)).toBe(10_000);
    expect(text).toMatch(/^x+\n\[truncated\]$/);
    expect(auditEntries()[0]).toMatchObject({ truncated: true, outputBytes: 10_000 });
  });

  it("stays under a limit too small for the mark", async () => {
    expect(textOf(await connect({ maxOutputBytes: 5 }).call("big"))).toBe("xxxxx");
  });

  it("answers with an error when the target takes too long", async () => {
    const mcp = connect({ timeoutMs: 4000 });
    const id = mcp.send("tools/call", { name: "slow" });
    const pids = await slowPids(folder);

    expect((await mcp.answerTo(id)).error).toEqual({
      code: -32000,
      message: "target 'slow' timed out",
    });
    await waitUntilEnded(pids);
    expect(auditEntries()).toMatchObject([{ status: "timeout", errorCode: "TIMEOUT" }]);
    expect(auditEntries()[0]?.durationMs).toBeGreaterThanOrEqual(3900);
  });

  it("writes one audit line per call", async () => {
    const mcp = connect();
    await mcp.call("build");
    await mcp.call("deploy");
    await mcp.request("tools/call", {});
    await mcp.request("tools/call", { name: "build", arguments: { jobs: 4 } });
    mcp.notify("tools/call", { name: "build" });
    await mcp.request("tools/list");
    await mcp.call("test");
    await mcp.close();

    const entries = auditEntries();
    expect(entries).toEqual([
      {
        timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        target: "build",
        allowed: true,
        status: "success",
        durationMs: expect.any(Number),
        exitCode: 0,
        truncated: false,
        outputBytes: expect.any(Number),
      },
      expect.objectContaining({
        target: "deploy",
        allowed: false,
        status: "rejected",
        errorCode: "TARGET_NOT_ALLOWED",
      }),
      expect.objectContaining({ target: "", allowed: false, errorCode: "PROTOCOL_ERROR" }),
      expect.objectContaining({ target: "build", errorCode: "INVALID_ARGUMENTS" }),
      expect.objectContaining({ target: "build", errorCode: "PROTOCOL_ERROR" }),
      expect.objectContaining({ target: "test", status: "success" }),
    ]);
  });

  it("does not run a call sent as a notification", async () => {
    await writeIn(folder, "targets.txt", "deploy\n");
    const mcp = connect();
    mcp.notify("tools/call", { name: "deploy" });
    await mcp.close();

    expect(mcp.answers()).toEqual([]);
    expect(existsSync(join(folder, "deployed.txt"))).toBe(false);
  });

  it("runs the calls one at a time, in order", async () => {
    const mcp = connect();
    mcp.send("tools/call", { name: "fail" });
    mcp.send("tools/call", { name: "build" });
    mcp.send("tools/call", { name: "test" });
    await mcp.close();

    expect(mcp.answers().map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(auditEntries().map(({ target }) => target)).toEqual(["fail", "build", "test"]);
  });

  it("kills a cancelled target, does not answer it and serves the next call", async () => {
    const mcp = connect();
    const id = mcp.send("tools/call", { name: "slow" });
    const pids = await slowPids(folder);
    mcp.notify("notifications/cancelled", { requestId: id });

    expect(textOf(await mcp.call("build")).trim()).toBe("building");
    await waitUntilEnded(pids);
    expect(mcp.answers().map((answer) => answer.id)).toEqual([2]);
    expect(auditEntries().map(({ status }) => status)).toEqual(["cancelled", "success"]);
  });

  it("refuses an id that is still pending and too many pending calls", async () => {
    const server = createServer();
    await server.loadAllowList();
    const call = (id: number) =>
      server.handleMessage({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "slow" },
      });
    const pending = Array.from({ length: 100 }, (_, index) => call(index));

    expect((await call(0))?.error?.message).toBe("a call with this id is still pending");
    expect((await call(100))?.error?.message).toBe("too many pending calls");

    await server.stop();
    for (const answer of await Promise.all(pending)) {
      expect(answer?.error?.message).toBe("server stopping");
    }
    expect((await call(101))?.error?.message).toBe("server stopping");
    expect(auditEntries()).toHaveLength(103);
  });

  it("runs nothing more once the audit log cannot be written", async () => {
    await writeIn(folder, "targets.txt", "build\ndeploy\n");
    const mcp = connect();
    await mcp.call("build");
    breakStream(audit.stream);

    const message = "the audit log cannot be written";
    expect((await mcp.call("build")).error?.message).toBe(message);
    expect((await mcp.call("deploy")).error?.message).toBe(message);
    expect(existsSync(join(folder, "deployed.txt"))).toBe(false);
  });
});

describe("start and stop", { timeout: 60_000 }, () => {
  it("waits for the pending calls when the client closes its side", async () => {
    const mcp = connect();
    mcp.send("tools/call", { name: "build" });
    await mcp.close();

    expect(textOf(mcp.answers()[0] ?? { jsonrpc: "", id: null }).trim()).toBe("building");
  });

  it("kills the running target when the signal is aborted", async () => {
    const controller = new AbortController();
    const mcp = connect({}, controller.signal);
    mcp.send("tools/call", { name: "slow" });
    mcp.send("tools/call", { name: "build" });
    const pids = await slowPids(folder);

    controller.abort();
    await mcp.served;

    await waitUntilEnded(pids);
    expect(auditEntries().map(({ status }) => status)).toEqual(["cancelled", "cancelled"]);
  });

  it("serves nothing when the signal is aborted before it starts", async () => {
    const mcp = connect({}, AbortSignal.abort());
    mcp.send("ping");
    await mcp.served;

    expect(mcp.answers()).toEqual([]);
  });

  it("kills the running target when the client is gone", async () => {
    const mcp = connect();
    mcp.send("tools/call", { name: "slow" });
    const pids = await slowPids(folder);

    mcp.output.stream.destroy(new Error("broken pipe"));
    await mcp.served;

    await waitUntilEnded(pids);
  });

  it("rejects when the input fails", async () => {
    const mcp = connect();
    await mcp.request("ping");
    mcp.input.destroy(new Error("read failed"));

    await expect(mcp.served).rejects.toThrow("read failed");
  });

  it("stops reading while the client does not read its answers", async () => {
    const input = new PassThrough();
    const output = new PassThrough({ highWaterMark: 10 });
    const served = createServer().start(input, output);
    const ping = '{"jsonrpc":"2.0","id":1,"method":"ping"}\n';
    input.end(ping.repeat(2000));

    await waitFor("the first answer", () => (output.readableLength > 0 ? true : undefined));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(output.writableLength + output.readableLength).toBeLessThan(ping.length * 100);

    let answers = 0;
    output.on("data", (chunk: Buffer) => {
      answers += chunk.toString().split("\n").length - 1;
    });
    await served;
    await waitFor("every answer", () => (answers === 2000 ? true : undefined));
  });

  it.each([
    ["a name that make would read as an option", "--version\n"],
    ["a file over 64 KiB", `${"# comment\n".repeat(7000)}build\n`],
  ])("does not start with %s in the list", async (_what, content) => {
    await writeIn(folder, "targets.txt", content);

    await expect(connect().served).rejects.toMatchObject({ code: "INVALID_ALLOWLIST" });
  });

  it("does not start without the allow-list file", async () => {
    await expect(connect({ allowlistPath: join(folder, "none") }).served).rejects.toThrow("ENOENT");
  });

  it("refuses limits out of range", () => {
    expect(() => createServer({ timeoutMs: 0 })).toThrow("timeoutMs must be an integer");
    expect(() => createServer({ maxOutputBytes: -1 })).toThrow("maxOutputBytes must be an integer");
  });
});
