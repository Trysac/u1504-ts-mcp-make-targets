# Testing

`npm test` runs the tests with coverage; at least 80 % of the lines, branches, functions and statements must be
covered. `npm run check` runs them together with the other gates. They need GNU Make in the `PATH`.

The tests are in `test/`:

| File | Contents |
|---|---|
| `allowlist.test.ts` | Comments, empty lines, invalid names and each size limit. |
| `text.test.ts` | Cutting text at a UTF-8 boundary and splitting a stream into lines. |
| `audit.test.ts` | One line per entry, long target names and a stream that fails. |
| `runner.test.ts` | Real `make` runs: exit codes, output limit, working folder, environment, timeout and cancellation. |
| `server.test.ts` | The protocol, through an in-memory client: listing, refusals, limits, queue, cancellation and audit. |
| `network.test.ts` | A listener on `127.0.0.1` counts the connections it gets while targets run, and no socket is opened. |
| `cli.test.ts` | The arguments, the exit codes, the example of the README and the built program. |
| `helpers.ts` | Temporary Makefiles, the in-memory client and checks on processes. |

The timeout and cancellation tests read the process ids of the target and its child, then wait until both have ended.
The part that stops the built program with a signal does not run on Windows, where a signal ends a process at once.

The tests do not use a real MCP client; the server has been checked against the protocol text only.
