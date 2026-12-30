/**
 * Stable machine-readable codes of the errors raised by the library.
 */
export type ErrorCode =
  | "INVALID_ALLOWLIST"
  | "INVALID_MAKEFILE"
  | "INVALID_TARGET"
  | "INVALID_OPTION"
  | "TARGET_NOT_ALLOWED"
  | "MAKE_EXECUTION_FAILED"
  | "TIMEOUT"
  | "CANCELLED"
  | "PROTOCOL_ERROR";

/**
 * Error raised by the library. Its message is cut to 200 characters.
 */
export class McpMakeTargetError extends Error {
  /** Stable machine-readable error code. */
  readonly code: ErrorCode;
  /** More details, such as `durationMs` for a run that was stopped. */
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message.slice(0, 200));
    this.name = "McpMakeTargetError";
    this.code = code;
    this.details = details;
  }
}
