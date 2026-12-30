/** One line read from a stream: its text, or the fact that it was over the limit. */
export type InputLine = { readonly text: string } | { readonly tooLarge: true };

const NEWLINE = 0x0a;

/**
 * Splits a byte stream into lines.
 *
 * A line over `maxBytes` is reported once, as soon as the limit is passed, and the rest of it is
 * dropped as it arrives, so memory stays bounded however long the line is.
 */
export async function* readLines(
  input: AsyncIterable<Buffer | string>,
  maxBytes: number,
): AsyncGenerator<InputLine> {
  let parts: Buffer[] = [];
  let size = 0;
  let discarding = false;

  for await (const chunk of input) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(NEWLINE, start);
      const end = newline === -1 ? bytes.length : newline;
      if (!discarding) {
        size += end - start;
        if (size > maxBytes) {
          discarding = true;
          parts = [];
          yield { tooLarge: true };
        } else {
          parts.push(bytes.subarray(start, end));
        }
      }
      if (newline === -1) {
        break;
      }
      if (!discarding) {
        yield { text: Buffer.concat(parts).toString("utf8") };
      }
      parts = [];
      size = 0;
      discarding = false;
      start = newline + 1;
    }
  }
  if (size > 0 && !discarding) {
    yield { text: Buffer.concat(parts).toString("utf8") };
  }
}
