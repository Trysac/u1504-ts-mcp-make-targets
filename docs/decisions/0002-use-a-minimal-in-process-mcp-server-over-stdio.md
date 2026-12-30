# Use a minimal in-process MCP server over stdio

Status: accepted

## Context

The tool offers allowed Makefile targets to agents over MCP, without a network transport. An MCP framework would add
dependencies to a program that runs commands for an agent, and most of it would not be used.

## Decision

Implement the part of MCP the tool needs: `initialize`, `ping`, `tools/list`, `tools/call` and
`notifications/cancelled`, as newline-delimited JSON-RPC over standard input and output, with no runtime dependency.

## Consequences

- The whole program can be read before trusting it, and has no dependency to update.
- New versions of the protocol must be added by hand. The server answers with the version the client asks for when it
  knows it, and with the latest one it knows otherwise.
- Resources, prompts, progress and the other parts of MCP are not offered.
