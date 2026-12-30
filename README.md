# @trysac/ts-mcp-make-targets

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets an agent run chosen targets of a
Makefile, and no others. It speaks MCP over standard input and output, and:

- offers one tool for each target named in an allow-list file;
- stops a target that takes too long (2 seconds by default), together with the processes it started;
- returns at most 10,000 bytes of output, marked `[truncated]` when some was left out;
- writes one JSON line to an audit log for each call, run or refused;
- opens no network socket itself, and has no runtime dependency.

The allow-list limits which targets can be asked for, not what a target does: a recipe runs with your user's rights.
Read [docs/SECURITY.md](docs/SECURITY.md) before you offer a target to an agent.

## Installation

You need Node.js 22 or later and GNU Make in the `PATH`. The package is not in the npm registry; install it from
the repository:

```bash
npm install -g git+https://github.com/Trysac/u1504-ts-mcp-make-targets.git
```

## Usage

Write the targets an agent may run in a text file, one per line. Empty lines and lines that start with `#` are
ignored:

```text
# Targets an agent may run, one per line.
test
```

Then add the server to the configuration of your MCP client. Most clients take this form; use absolute paths,
because the client decides the folder the server starts in:

```json
{
  "mcpServers": {
    "make": {
      "command": "ts-mcp-make-targets",
      "args": [
        "--timeout-ms", "60000",
        "--audit-log", "/home/me/project/audit.jsonl",
        "/home/me/project/Makefile",
        "/home/me/project/targets.txt"
      ]
    }
  }
}
```

To see what the client receives, send it the three requests of [examples/requests.jsonl](examples/requests.jsonl):
list the tools, run `test`, and run `publish`, which is in the Makefile but not in the list.

```console
$ ts-mcp-make-targets examples/Makefile examples/targets.txt < examples/requests.jsonl 2> audit.jsonl
{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"test","description":"Run make target 'test'","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}]}}
{"jsonrpc":"2.0","id":3,"error":{"code":-32602,"message":"target not allowed"}}
{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"3 tests passed\n"}],"isError":false}}
```

The refusal comes first because it does not wait for `make`. `audit.jsonl` then holds a line for each call:

```json
{"timestamp":"2026-12-30T22:10:50.583Z","target":"publish","allowed":false,"status":"rejected","errorCode":"TARGET_NOT_ALLOWED"}
{"timestamp":"2026-12-30T22:10:50.727Z","target":"test","allowed":true,"status":"success","durationMs":171,"exitCode":0,"truncated":false,"outputBytes":15}
```

### Options

`ts-mcp-make-targets [options] <Makefile> <allow-list>`

| Option | Meaning | Default |
|---|---|---|
| `--timeout-ms <n>` | Stop a target after `n` milliseconds | `2000` |
| `--max-output-bytes <n>` | Return at most `n` bytes of output, the mark included | `10000` |
| `--cwd <folder>` | Folder `make` runs in | the folder of the Makefile |
| `--audit-log <file>` | Append the audit log to this file | standard error |
| `--help`, `--version` | Show the help or the version | |

Exit code: 0 when the client closed the connection, 1 when the server could not start or failed, 2 for wrong
arguments, and 128 plus the signal number when a signal stopped it.

### Behaviour

- A target name has 1 to 200 letters, digits, `_`, `.`, `/` or `-`, and does not start with `-`. Some clients accept
  only shorter tool names, or none with a `/` or a `.`.
- The allow-list is read once, at start. It holds at most 1,000 targets and 64 KiB.
- Tools take no arguments, so a call cannot set a make variable.
- Calls run one at a time, in order; at most 100 may be pending.
- Standard output and standard error of the target are returned together. A target that fails is a tool result with
  `isError: true` and its output, not a protocol error.
- When the client cancels a call (`notifications/cancelled`), closes its output or stops the server with a signal, the
  running target is killed.

| Error | Message |
|---|---|
| `-32700` | `parse error` |
| `-32600` | `invalid request`, `message too large` (over 1 MiB), `a call with this id is still pending` |
| `-32601` | `method not found: …` |
| `-32602` | `target not allowed`, `missing target name`, `targets take no arguments` |
| `-32000` | `target '…' timed out`, `too many pending calls`, `server stopping`, `the audit log cannot be written` |

## Library

The same server can run inside a Node.js program:

```ts
import { createWriteStream } from "node:fs";
import { McpServer } from "@trysac/ts-mcp-make-targets";

const server = new McpServer({
  makefilePath: "Makefile",
  allowlistPath: "targets.txt",
  auditStream: createWriteStream("audit.jsonl", { flags: "a" }),
});
await server.start(process.stdin, process.stdout);
```

Without `auditStream`, the library writes no audit log. The package also exports the parts of the server:
`runMakeTarget`, `parseAllowList`, `AuditLogger`, the error class `McpMakeTargetError` with a stable `code`, and the
default limits. Their documentation is in the type declarations.

## Development

`npm ci`, then `make ci` or `npm run check`, runs every check. See [docs/TESTING.md](docs/TESTING.md) and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
