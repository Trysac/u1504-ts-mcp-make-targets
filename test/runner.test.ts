import { mkdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMakeTarget } from "../src/index.js";
import {
  createFolder,
  removeFolder,
  slowPids,
  waitUntilEnded,
  writeIn,
  writeMakefile,
} from "./helpers.js";

let folder: string;
let makefilePath: string;
const makeVariables = { MAKEFLAGS: process.env.MAKEFLAGS, MAKELEVEL: process.env.MAKELEVEL };

function restoreMakeVariables(): void {
  for (const [name, value] of Object.entries(makeVariables)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
}

beforeEach(async () => {
  folder = await createFolder();
  makefilePath = await writeMakefile(folder);
});

afterEach(async () => {
  restoreMakeVariables();
  await removeFolder(folder);
});

/** Replaces the Makefile with one whose target `run` executes the given Node.js script. */
async function useScript(script: string): Promise<void> {
  await writeIn(folder, "run.mjs", script);
  await writeIn(folder, "Makefile", "run:\n\t@node run.mjs\n");
}

const timeoutMs = 20_000;

describe("runMakeTarget", { timeout: 60_000 }, () => {
  it("returns the output and the exit code of a target", async () => {
    const result = await runMakeTarget({ makefilePath, target: "build", timeoutMs });

    expect(result.output.trim()).toBe("building");
    expect(result.exitCode).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("returns a failed target as a result, with what it wrote to standard error", async () => {
    const result = await runMakeTarget({ makefilePath, target: "fail", timeoutMs });

    expect(result.exitCode).toBe(2);
    expect(result.output).toContain("missing is not defined");
  });

  it("keeps standard output and standard error in the order they were written", async () => {
    await useScript(
      [
        "const pause = () => new Promise((resolve) => setTimeout(resolve, 300));",
        'process.stderr.write("one ");',
        "await pause();",
        'process.stdout.write("two ");',
        "await pause();",
        'process.stderr.write("three");',
      ].join("\n"),
    );

    const result = await runMakeTarget({ makefilePath, target: "run", timeoutMs });

    expect(result.output).toBe("one two three");
  });

  it("puts together a character that arrives in two parts", async () => {
    await useScript(
      [
        'const bytes = Buffer.from("é");',
        "process.stdout.write(bytes.subarray(0, 1));",
        "await new Promise((resolve) => setTimeout(resolve, 300));",
        "process.stdout.write(bytes.subarray(1));",
      ].join("\n"),
    );

    const result = await runMakeTarget({ makefilePath, target: "run", timeoutMs });

    expect(result.output).toBe("é");
  });

  it("keeps the first bytes of a long output", async () => {
    const result = await runMakeTarget({
      makefilePath,
      target: "big",
      timeoutMs,
      maxOutputBytes: 10_000,
    });

    expect(result.output).toBe("x".repeat(10_000));
    expect(result.truncated).toBe(true);
    expect(result.exitCode).toBe(0);
  });

  it("does not mark an output of exactly the limit as truncated", async () => {
    const result = await runMakeTarget({
      makefilePath,
      target: "big",
      timeoutMs,
      maxOutputBytes: 100_000,
    });

    expect(result.output).toHaveLength(100_000);
    expect(result.truncated).toBe(false);
  });

  it("kills the target and its children on timeout", async () => {
    const run = runMakeTarget({ makefilePath, target: "slow", timeoutMs: 4000 });
    run.catch(() => {});
    const pids = await slowPids(folder);
    expect(pids).toHaveLength(2);

    await expect(run).rejects.toMatchObject({
      name: "McpMakeTargetError",
      code: "TIMEOUT",
      message: "target 'slow' timed out after 4000ms",
    });
    await waitUntilEnded(pids);
  });

  it("stops a target after two seconds by default", async () => {
    const start = performance.now();

    await expect(runMakeTarget({ makefilePath, target: "slow" })).rejects.toMatchObject({
      message: "target 'slow' timed out after 2000ms",
    });
    expect(performance.now() - start).toBeGreaterThan(1900);
  });

  it("kills the target and its children when the signal is aborted", async () => {
    const controller = new AbortController();
    const run = runMakeTarget({
      makefilePath,
      target: "slow",
      timeoutMs,
      signal: controller.signal,
    });
    run.catch(() => {});
    const pids = await slowPids(folder);

    controller.abort();

    await expect(run).rejects.toMatchObject({ code: "CANCELLED" });
    await waitUntilEnded(pids);
  });

  it("does not start make when the signal is already aborted", async () => {
    await expect(
      runMakeTarget({ makefilePath, target: "build", signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ code: "CANCELLED" });
  });

  it("runs in the folder of the Makefile unless another one is given", async () => {
    await useScript("process.stdout.write(process.cwd());");
    await writeIn(folder, "Makefile", `run:\n\t@node "${join(folder, "run.mjs")}"\n`);
    const other = join(folder, "other");
    await mkdir(other);

    const own = await runMakeTarget({ makefilePath, target: "run", timeoutMs });
    const given = await runMakeTarget({ makefilePath, target: "run", timeoutMs, cwd: other });

    expect(await realpath(own.output)).toBe(folder);
    expect(await realpath(given.output)).toBe(other);
  });

  it("resolves a relative Makefile against the current folder, not against cwd", async () => {
    const other = join(folder, "other");
    await mkdir(other);

    const result = await runMakeTarget({
      makefilePath: relative(process.cwd(), makefilePath),
      target: "build",
      timeoutMs,
      cwd: other,
    });

    expect(result.output.trim()).toBe("building");
  });

  it("ignores the options of an outer make", async () => {
    process.env.MAKEFLAGS = "n";
    process.env.MAKELEVEL = "3";
    await useScript('process.stdout.write(process.env.MAKELEVEL ?? "none");');

    const result = await runMakeTarget({ makefilePath, target: "run", timeoutMs });

    // With `-n`, make would print the recipe instead of running it.
    expect(result.output).toBe("1");
  });

  it.each(["", "-n", "--eval=x", "a b", "a;b", "$(shell id)", "A=1", "build\n", "x".repeat(201)])(
    "refuses the target name %j",
    async (target) => {
      await expect(runMakeTarget({ makefilePath, target })).rejects.toMatchObject({
        code: "INVALID_TARGET",
      });
    },
  );

  it.each(["", "x".repeat(4097)])("refuses a Makefile path of a wrong length", async (path) => {
    await expect(runMakeTarget({ makefilePath: path, target: "build" })).rejects.toMatchObject({
      code: "INVALID_MAKEFILE",
    });
  });

  it.each([
    { timeoutMs: 0 },
    { timeoutMs: 1.5 },
    { timeoutMs: Number.NaN },
    { timeoutMs: 2 ** 31 },
    { maxOutputBytes: 0 },
    { maxOutputBytes: 16 * 1024 * 1024 + 1 },
  ])("refuses the limit %j", async (limit) => {
    await expect(runMakeTarget({ makefilePath, target: "build", ...limit })).rejects.toMatchObject({
      code: "INVALID_OPTION",
    });
  });

  it("reports that make could not be started", async () => {
    await expect(
      runMakeTarget({ makefilePath, target: "build", cwd: join(folder, "missing") }),
    ).rejects.toMatchObject({ code: "MAKE_EXECUTION_FAILED" });
  });
});
