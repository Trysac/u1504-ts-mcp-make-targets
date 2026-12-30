import { McpMakeTargetError } from "./errors.js";

/**
 * Options for parsing an allow-list.
 */
export interface ParseAllowListOptions {
  /** Maximum number of allowed targets (default 1000). */
  maxEntries?: number;
  /** Maximum length of a single target name (default 200). */
  maxLineLength?: number;
  /** Maximum total size of the allow-list in bytes (default 64 KiB). */
  maxTotalBytes?: number;
}

/** Limits used by {@link parseAllowList} when an option is left out. */
export const DEFAULT_ALLOWLIST_LIMITS = {
  maxEntries: 1000,
  maxLineLength: 200,
  maxTotalBytes: 64 * 1024,
} as const;

/** Target names are restricted to a safe subset of make target characters. */
const VALID_TARGET_PATTERN = /^[A-Za-z0-9_./-]+$/;

/**
 * Parses an allow-list file content into a set of target names.
 *
 * Blank lines and lines starting with `#` are ignored. Every other line must
 * contain exactly one target name matching `[A-Za-z0-9_.\/-]+`, must not start
 * with `-` (so it can never be read as a make option) and must not exceed the
 * configured limits.
 *
 * @param content - The allow-list file content.
 * @param options - Optional limits (see {@link DEFAULT_ALLOWLIST_LIMITS}).
 * @returns A set of allowed target names.
 * @throws {McpMakeTargetError} When the content violates any limit or contains an invalid target name.
 */
export function parseAllowList(content: string, options: ParseAllowListOptions = {}): Set<string> {
  const maxEntries = options.maxEntries ?? DEFAULT_ALLOWLIST_LIMITS.maxEntries;
  const maxLineLength = options.maxLineLength ?? DEFAULT_ALLOWLIST_LIMITS.maxLineLength;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_ALLOWLIST_LIMITS.maxTotalBytes;

  if (Buffer.byteLength(content, "utf8") > maxTotalBytes) {
    throw new McpMakeTargetError("INVALID_ALLOWLIST", `allow-list exceeds ${maxTotalBytes} bytes`);
  }

  const entries = new Set<string>();
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    if (line.length > maxLineLength) {
      throw new McpMakeTargetError(
        "INVALID_ALLOWLIST",
        `target name exceeds ${maxLineLength} characters`,
      );
    }
    if (!VALID_TARGET_PATTERN.test(line) || line.startsWith("-")) {
      throw new McpMakeTargetError(
        "INVALID_ALLOWLIST",
        `invalid target name: ${line.slice(0, 100)}`,
      );
    }
    entries.add(line);
    if (entries.size > maxEntries) {
      throw new McpMakeTargetError("INVALID_ALLOWLIST", `allow-list exceeds ${maxEntries} entries`);
    }
  }
  return entries;
}
