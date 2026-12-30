# Architecture

`@trysac/ts-mcp-make-targets` is a command and a library with no runtime dependency: only Node.js built-in modules.

## Modules

| Module | Contents |
|---|---|
| `src/main.ts` | The command: connects signals and the exit code to `cli.ts`. |
| `src/cli.ts` | Reads the arguments, opens the audit log and starts the server. |
| `src/server.ts` | `McpServer`: the JSON-RPC messages, the queue of calls and what is audited. |
| `src/runner.ts` | `runMakeTarget`: starts `make`, collects its output and kills it. |
| `src/allowlist.ts` | `parseAllowList`: the allow-list file, with size limits. |
| `src/audit.ts` | `AuditLogger`: one JSON line per call. |
| `src/lines.ts` | Splits a stream into lines without holding a line over the limit. |
| `src/text.ts` | Cuts text to a number of UTF-8 bytes. |
| `src/limits.ts` | Checks the limits a caller gives. |
| `src/errors.ts` | `McpMakeTargetError`, with a stable `code`. |
| `src/version.ts` | The version the server announces. |
| `src/index.ts` | The public exports of the library. |

## A call

1. `lines.ts` gives the server one line; the server parses it as a JSON-RPC request.
2. A call with an unknown target, with arguments or over the limit of pending calls is refused and audited at once.
3. The other calls wait in a queue and run one at a time, because two targets of one Makefile may write the same
   files. Meanwhile the server still answers `ping`, `tools/list` and refusals, and receives cancellations. So answers
   can come in another order than the requests; JSON-RPC pairs them by `id`.
4. The runner starts `make -f <Makefile> -- <target>` without a shell. On POSIX systems `make` leads its own process
   group, so one signal reaches everything it started. On Windows `taskkill /T` walks the process tree.
5. Standard output and standard error go to one buffer, in the order they are read. The bytes over the limit are read
   and dropped, so the target is never blocked by a full pipe. The mark `[truncated]` counts towards the limit.
6. The audit line is written before the answer. If it cannot be written, the client gets an error, and the server runs
   no other target.

A call that ends by timeout or cancellation is answered, or dropped, once the killed processes have closed their
output, and after five seconds at most.

## End of the server

When the input ends, the server finishes the pending calls. When the output breaks or a signal arrives, it kills the
running target and drops the rest.

## Decisions

See [decisions/](decisions/). The limits of what the server protects are in [SECURITY.md](SECURITY.md).
