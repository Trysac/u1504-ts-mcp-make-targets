import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import type { AuditEntry } from "../src/index.js";
import { VERSION } from "../src/version.js";
import {
  type Answer,
  createFolder,
  readAudit,
  removeFolder,
  Sink,
  slowPids,
  textOf,
  waitUntilEnded,
  writeIn,
  writeMakefile,
} from "./helpers.js";

const root = join(import.meta.dirname, "..");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string;
  bin: Record<string, string>;
};

let folder: string;
let makefilePath: string;
let allowlistPath: string;

beforeEach(async () => {
  folder = await createFolder();
  makefilePath = await writeMakefile(folder);
  allowlistPath = await writeIn(folder, "targets.txt", "build\nslow\n");
});

afterEach(() => removeFolder(folder));

function callLine(name: string): string {
  return `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } })}\n`;
}

async function runWith(args: string[], input = "") {
  const stdin = new PassThrough();
  stdin.end(input);
  const stdout = new Sink();
  const stderr = new Sink();
  const exitCode = await run(args, { stdin, stdout: stdout.stream, stderr: stderr.stream });
  return { exitCode, stdout, stderr };
}

describe("run", { timeout: 60_000 }, () => {
  it("answers the example of the README as the README shows", async () => {
    const readme = readFileSync(join(root, "README.md"), "utf8").replaceAll("\r\n", "\n");
    const example = /```console\n\$ ([^\n]+)\n(.*?)```/s.exec(readme);
    expect(example?.[1]).toBe(
      "ts-mcp-make-targets examples/Makefile examples/targets.txt < examples/requests.jsonl 2> audit.jsonl",
    );
    const requests = readFileSync(join(root, "examples", "requests.jsonl"), "utf8");
    const files = [join(root, "examples", "Makefile"), join(root, "examples", "targets.txt")];

    const { exitCode, stdout } = await runWith(["--timeout-ms", "20000", ...files], requests);

    expect(exitCode).toBe(0);
    const shown = (example?.[2] ?? "").trim().split("\n");
    expect(stdout.json<Answer>()).toEqual(shown.map((line) => JSON.parse(line)));
  });

  it("serves until the client closes the connection, with the audit log on stderr", async () => {
    const args = ["--timeout-ms", "20000", makefilePath, allowlistPath];
    const { exitCode, stdout, stderr } = await runWith(args, callLine("build"));

    expect(exitCode).toBe(0);
    const [answer] = stdout.json<Answer>();
    expect(answer && textOf(answer).trim()).toBe("building");
    expect(stderr.json<AuditEntry>()).toMatchObject([{ target: "build", status: "success" }]);
  });

  it("appends the audit log to a file", async () => {
    const auditPath = await writeIn(folder, "audit.jsonl", '{"target":"earlier"}\n');
    const args = ["--audit-log", auditPath, "--cwd", folder, makefilePath, allowlistPath];
    const { exitCode, stderr } = await runWith(args, callLine("deploy"));

    expect(exitCode).toBe(0);
    expect(stderr.toString()).toBe("");
    expect((await readAudit(auditPath)).map(({ target }) => target)).toEqual(["earlier", "deploy"]);
  });

  it("applies the limits given", async () => {
    const args = ["--max-output-bytes", "4", "--timeout-ms", "20000", makefilePath, allowlistPath];
    const { stdout } = await runWith(args, callLine("build"));

    const [answer] = stdout.json<Answer>();
    expect(answer && textOf(answer)).toBe("buil");
  });

  it("prints its help and its version", async () => {
    const help = await runWith(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toMatch(/^Usage: ts-mcp-make-targets /);

    const version = await runWith(["--version"]);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.toString()).toBe(`${packageJson.version}\n`);
    expect(VERSION).toBe(packageJson.version);
  });

  it.each([
    [[], "a Makefile and an allow-list file are needed"],
    [["a"], "a Makefile and an allow-list file are needed"],
    [["a", "b", "c"], "a Makefile and an allow-list file are needed"],
    [["--port", "80", "a", "b"], "--port"],
    [["--timeout-ms", "2s", "a", "b"], "--timeout-ms must be a whole number"],
    [["--timeout-ms", "0", "a", "b"], "timeoutMs must be an integer from 1"],
  ])("refuses the arguments %j", async (args, message) => {
    const { exitCode, stdout, stderr } = await runWith(args);

    expect(exitCode).toBe(2);
    expect(stdout.toString()).toBe("");
    expect(stderr.toString()).toContain(message);
    expect(stderr.toString()).toContain("Usage: ts-mcp-make-targets");
  });

  it("fails when a file is missing", async () => {
    const missing = join(folder, "none", "file");
    for (const args of [
      [missing, allowlistPath],
      [makefilePath, missing],
      ["--audit-log", missing, makefilePath, allowlistPath],
    ]) {
      const { exitCode, stderr } = await runWith(args);

      expect(exitCode).toBe(1);
      expect(stderr.toString()).toMatch(/^ts-mcp-make-targets: ENOENT/);
    }
  });
});

describe("the built program", { timeout: 60_000 }, () => {
  async function build(): Promise<string> {
    const compiler = join(root, "node_modules", "typescript", "bin", "tsc");
    const outDir = join(folder, "dist");
    const args = [compiler, "-p", join(root, "tsconfig.build.json"), "--outDir", outDir];
    const { status, stdout } = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect(stdout).toBe("");
    expect(status).toBe(0);
    await writeIn(folder, "package.json", '{"type":"module"}\n');
    expect(packageJson.bin).toEqual({ "ts-mcp-make-targets": "./dist/main.js" });
    return join(outDir, "main.js");
  }

  it("serves over its standard streams and stops its target on a signal", async () => {
    const program = await build();
    const args = [program, "--timeout-ms", "20000", makefilePath, allowlistPath];

    const served = spawnSync(process.execPath, args, {
      input: callLine("build"),
      encoding: "utf8",
    });
    expect(served.status).toBe(0);
    expect(textOf(JSON.parse(served.stdout) as Answer).trim()).toBe("building");

    // Windows ends a process at once on SIGTERM, so there is nothing to stop in order.
    if (process.platform !== "win32") {
      const child = spawn(process.execPath, args, { stdio: ["pipe", "ignore", "ignore"] });
      const exited = new Promise((resolve) => child.on("exit", resolve));
      child.stdin.write(callLine("slow"));
      const pids = await slowPids(folder);
      child.kill("SIGTERM");

      expect(await exited).toBe(143);
      await waitUntilEnded(pids);
    }
  }, 60_000);
});
