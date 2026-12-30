import { McpMakeTargetError } from "./errors.js";

/** Default time a target may run, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 2000;

/** Default size of the text returned for one call, in bytes. */
export const DEFAULT_MAX_OUTPUT_BYTES = 10000;

/** Longest delay a Node.js timer can hold; a larger one would fire at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** Largest output limit: 16 MiB, held in memory for each call. */
const MAX_OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024;

function checkInteger(name: string, value: number, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new McpMakeTargetError("INVALID_OPTION", `${name} must be an integer from 1 to ${max}`);
  }
  return value;
}

/** Returns the timeout to use, or throws `INVALID_OPTION` when it is out of range. */
export function checkTimeoutMs(value: number | undefined): number {
  return checkInteger("timeoutMs", value ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
}

/** Returns the output limit to use, or throws `INVALID_OPTION` when it is out of range. */
export function checkMaxOutputBytes(value: number | undefined): number {
  return checkInteger("maxOutputBytes", value ?? DEFAULT_MAX_OUTPUT_BYTES, MAX_OUTPUT_LIMIT_BYTES);
}
