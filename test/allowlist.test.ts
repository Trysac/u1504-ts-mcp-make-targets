import { describe, expect, it } from "vitest";
import { McpMakeTargetError, parseAllowList } from "../src/index.js";

describe("parseAllowList", () => {
  it("parses allowed targets and ignores comments and blanks", () => {
    const content = "ci\n# comment\n\nbuild\n";
    const allowed = parseAllowList(content);
    expect([...allowed]).toEqual(["ci", "build"]);
  });

  it("rejects invalid characters", () => {
    expect(() => parseAllowList("bad target")).toThrow(McpMakeTargetError);
    expect(() => parseAllowList("target")).not.toThrow();
  });

  it("rejects targets that look like make options", () => {
    expect(() => parseAllowList("-p")).toThrow(/invalid target name/);
    expect(() => parseAllowList("--eval=leak")).toThrow(/invalid target name/);
    expect(() => parseAllowList("ci\n-n\n")).toThrow(/invalid target name/);
  });

  it("enforces max entries", () => {
    const lines = Array.from({ length: 1001 }, (_, i) => `t${i}`).join("\n");
    expect(() => parseAllowList(lines)).toThrow(/exceeds 1000 entries/);
  });

  it("enforces max line length", () => {
    const longTarget = "a".repeat(201);
    expect(() => parseAllowList(longTarget)).toThrow(/exceeds 200 characters/);
  });

  it("enforces total bytes limit", () => {
    const big = "a".repeat(64 * 1024 + 1);
    expect(() => parseAllowList(big)).toThrow(/exceeds 65536 bytes/);
  });

  it("honours custom limits", () => {
    expect(() => parseAllowList("a\nb\n", { maxEntries: 1 })).toThrow(/exceeds 1 entries/);
    expect(() => parseAllowList("abc", { maxLineLength: 2 })).toThrow(/exceeds 2 characters/);
    expect(() => parseAllowList("abc", { maxTotalBytes: 2 })).toThrow(/exceeds 2 bytes/);
    expect(
      parseAllowList("a\nb\n", { maxEntries: 2, maxLineLength: 5, maxTotalBytes: 10 }),
    ).toEqual(new Set(["a", "b"]));
  });
});
