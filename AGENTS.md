# AGENTS.md

Operating guide for humans and coding agents working on `@trysac/ts-mcp-make-targets`.

## Commands

| Purpose | Command |
|---|---|
| Install dependencies | `npm install` |
| Every quality gate (run before each commit) | `npm run check` |
| Lint and format check | `npm run lint` |
| Apply formatting | `npm run format` |
| Type check | `npm run typecheck` |
| Tests with coverage | `npm test` |
| Build `dist/` | `npm run build` |

`npm run check` runs, in order and stopping at the first failure: Biome (lint + format), `tsc --noEmit`,
Vitest with coverage (80 % minimum for lines, branches, functions and statements), the documentation check
(`docs-manifest.json`) and gitleaks. Without gitleaks installed it fails unless
`FABRICA_ALLOW_MISSING_GITLEAKS=1` is set.

## Folder map

| Path | Contents |
|---|---|
| `src/` | Source. `src/index.ts` is the library's only entry point; `src/main.ts` is the command. |
| `test/` | Vitest suites; see `docs/TESTING.md`. |
| `examples/` | The Makefile, allow-list and requests of the README example, which a test runs. |
| `scripts/` | Gate runner (`check.mjs`) and docs check (`check-docs.mjs`). Factory-owned. |
| `docs/` | Architecture, testing, security, project record, stack and decision records. |
| `.github/` | CI wrapper and Dependabot. Factory-owned. |
| `fabrica.json` | Install and check commands used by the factory. Factory-owned. |
| `docs-manifest.json` | Documentation files the docs check requires. Factory-owned. |

## Conventions

- TypeScript strict mode, ES modules, Node.js 22+. Relative imports use the `.js` extension.
- Every export is documented with TSDoc and covered by tests.
- Behavior changes start with a failing test.
- Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`); see CONTRIBUTING.md.
- User-visible changes are added to `CHANGELOG.md` under `Unreleased`.
- A new architectural decision gets a record in `docs/decisions/NNNN-title.md`.
- Runtime dependencies need a reason recorded in `docs/STACK.md`; prefer none.

## Limits

- Do not edit `.github/`, `fabrica.json`, `docs-manifest.json` or `scripts/`. They belong to the factory;
  propose changes in an issue instead.
- Never push to `main`; work on a branch and open a pull request.
- Never commit secrets, tokens or `.env` files, and never paste them into logs or prompts.
- Do not lower coverage thresholds or disable lint rules to make a gate pass.
- Do not commit `node_modules/`, `dist/` or `coverage/`.
