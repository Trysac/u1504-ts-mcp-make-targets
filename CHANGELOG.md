# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Entries are derived from Conventional Commits.

## [Unreleased]

### Added

- MCP server over standard input and output that offers the allowed targets of a Makefile as tools, with a time limit,
  a limit of 10,000 bytes of output and a JSON-lines audit log.
- Command `ts-mcp-make-targets`, with `--timeout-ms`, `--max-output-bytes`, `--cwd` and `--audit-log`.
- Cancellation of a call with `notifications/cancelled`; the running target is killed when the server stops.
- Library exports: `McpServer`, `runMakeTarget`, `parseAllowList` and `AuditLogger`.
- Initial project structure from the factory utility template.
