/**
 * Public entry point of @trysac/ts-mcp-make-targets: the MCP server, the allow-list parser, the
 * make runner, the audit logger and the error class.
 */

export {
  DEFAULT_ALLOWLIST_LIMITS,
  type ParseAllowListOptions,
  parseAllowList,
} from "./allowlist.js";
export {
  type AuditEntry,
  AuditLogger,
  type AuditStatus,
} from "./audit.js";
export {
  type ErrorCode,
  McpMakeTargetError,
} from "./errors.js";
export { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_TIMEOUT_MS } from "./limits.js";
export {
  type RunMakeTargetOptions,
  type RunMakeTargetResult,
  runMakeTarget,
} from "./runner.js";
export {
  type JsonRpcResponse,
  MAX_MESSAGE_BYTES,
  McpServer,
  type McpServerOptions,
  type RequestId,
  type Tool,
} from "./server.js";
