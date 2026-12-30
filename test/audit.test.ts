import { describe, expect, it } from "vitest";
import { type AuditEntry, AuditLogger } from "../src/index.js";
import { breakStream, Sink } from "./helpers.js";

const entry: AuditEntry = {
  timestamp: "2030-05-01T10:00:00.000Z",
  target: "build",
  allowed: true,
  status: "success",
  durationMs: 12,
  exitCode: 0,
  truncated: false,
  outputBytes: 9,
};

describe("AuditLogger", () => {
  it("writes one JSON line per entry", async () => {
    const sink = new Sink();
    const logger = new AuditLogger(sink.stream);

    await logger.log(entry);
    await logger.log({ ...entry, target: "two\nlines", status: "rejected" });

    expect(sink.json()).toEqual([entry, { ...entry, target: "two\nlines", status: "rejected" }]);
    expect(logger.failed).toBe(false);
  });

  it("cuts a target name to 200 characters", async () => {
    const sink = new Sink();

    await new AuditLogger(sink.stream).log({ ...entry, target: "x".repeat(5000) });

    expect(sink.json<AuditEntry>()[0]?.target).toBe("x".repeat(200));
  });

  it("rejects, and says so afterwards, when the stream does not accept the line", async () => {
    const sink = new Sink();
    breakStream(sink.stream);
    const logger = new AuditLogger(sink.stream);

    await expect(logger.log(entry)).rejects.toThrow("no space left");
    expect(logger.failed).toBe(true);
  });
});
