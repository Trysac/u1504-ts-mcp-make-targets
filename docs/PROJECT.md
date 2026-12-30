# Project record

## Objective

Provide a stdio MCP server that lets an agent run only approved targets of a Makefile. The server limits the time and
the output of each call, records every call in a JSON-lines audit log and opens no network socket.

## Scope

- Start from a Makefile and an allow-list file, with the command `ts-mcp-make-targets` or as a library. Each allowed
  target is one tool, with the same name.
- Run a target as `make -f <Makefile> -- <target>`, by default for at most 2,000 ms and returning at most 10,000 bytes.
- Kill `make` and the processes it started when the time ends, the client cancels the call or the server stops.
- Write one audit line per `tools/call`, refused calls included.
- Speak newline-delimited JSON-RPC over standard input and output, with the MCP methods `initialize`, `ping`,
  `tools/list` and `tools/call` and the notification `notifications/cancelled`. Other notifications are ignored.

## Out of scope

- Running shell commands, or targets that are not in the allow-list.
- Arguments for a target, make variables included.
- Any network transport.
- Confining what a recipe does; see [SECURITY.md](SECURITY.md).
