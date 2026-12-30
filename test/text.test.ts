import { describe, expect, it } from "vitest";
import { type InputLine, readLines } from "../src/lines.js";
import { truncateUtf8 } from "../src/text.js";

async function read(chunks: (string | Buffer)[], maxBytes: number): Promise<InputLine[]> {
  async function* input(): AsyncGenerator<string | Buffer> {
    yield* chunks;
  }
  const lines: InputLine[] = [];
  for await (const line of readLines(input(), maxBytes)) {
    lines.push(line);
  }
  return lines;
}

describe("truncateUtf8", () => {
  it.each([
    ["abc", 3, "abc"],
    ["abc", 2, "ab"],
    ["aé", 2, "a"],
    ["aé", 3, "aé"],
    ["€€", 5, "€"],
    ["😀", 3, ""],
    ["abc", 0, ""],
  ])("cuts %j to %i bytes", (text, maxBytes, expected) => {
    expect(truncateUtf8(text, maxBytes)).toBe(expected);
  });
});

describe("readLines", () => {
  it("joins the parts of a line and splits a part with several lines", async () => {
    expect(await read(["a", "b\nc", "d\n\ne"], 10)).toEqual([
      { text: "ab" },
      { text: "cd" },
      { text: "" },
      { text: "e" },
    ]);
  });

  it("puts together a character split between two parts", async () => {
    const bytes = Buffer.from("é\n");

    expect(await read([bytes.subarray(0, 1), bytes.subarray(1)], 10)).toEqual([{ text: "é" }]);
  });

  it("accepts a line of exactly the limit", async () => {
    expect(await read(["1234\n", "1234"], 4)).toEqual([{ text: "1234" }, { text: "1234" }]);
  });

  it("reports a line over the limit once and goes on with the next one", async () => {
    expect(await read(["123", "45", "67890", "1\nok\n"], 4)).toEqual([
      { tooLarge: true },
      { text: "ok" },
    ]);
  });

  it("reports a line over the limit before it ends", async () => {
    async function* endless(): AsyncGenerator<string> {
      for (;;) {
        yield "xxxxx";
      }
    }

    const first = await readLines(endless(), 4).next();

    expect(first.value).toEqual({ tooLarge: true });
  });
});
