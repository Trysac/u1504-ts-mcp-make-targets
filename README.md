# ts-mcp-make-targets

[![npm version](https://img.shields.io/npm/v/@trysac/ts-mcp-make-targets.svg)](https://www.npmjs.com/package/@trysac/ts-mcp-make-targets)
[![license: MIT](https://img.shields.io/npm/l/@trysac/ts-mcp-make-targets.svg)](LICENSE)
[![CI](https://github.com/Trysac/u1504-ts-mcp-make-targets/actions/workflows/ci.yml/badge.svg)](https://github.com/Trysac/u1504-ts-mcp-make-targets/actions/workflows/ci.yml)

stdio MCP server that exposes allow-listed Makefile targets to agents, with a timeout, truncated output and an audit log

## Problem

Describe in two or three sentences the concrete problem this utility solves, who hits it, and why existing
packages do not solve it well. Keep it factual; link to an issue or decision record when there is one.

## Install

```sh
npm install @trysac/ts-mcp-make-targets
```

Requires Node.js 20 or newer. The package ships ES modules with TypeScript declarations.

## Usage

```ts
import { greet } from "@trysac/ts-mcp-make-targets";

// Build a greeting; surrounding whitespace is ignored.
const message = greet("  Ada ");
console.log(message); // "Hello, Ada!"

try {
  greet("   ");
} catch (error) {
  console.error((error as Error).message); // "name must not be empty"
}
```

## API

| Export | Signature | Description |
|---|---|---|
| `greet` | `(name: string) => string` | Placeholder API; replace it with the real one. |

## Development

```sh
npm install
npm run check   # lint, format, types, tests with coverage, docs, secrets
```

See [AGENTS.md](AGENTS.md) for the full command list and [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow.

## How to verify

Run `make ci` from the repository root. It runs the same gate as the factory and CI, and it must pass before a pull request.

## License

[MIT](LICENSE) © 2026 Miguel Gomez
