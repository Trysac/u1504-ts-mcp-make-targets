/**
 * Cuts `text` so that its UTF-8 encoding takes at most `maxBytes` bytes, without splitting a
 * character.
 */
export function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) {
    return text;
  }
  let end = Math.max(0, maxBytes);
  // 10xxxxxx is a continuation byte: a cut in front of one would split a character.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.toString("utf8", 0, end);
}
