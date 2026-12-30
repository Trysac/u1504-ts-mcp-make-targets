#!/usr/bin/env node
import { run } from "./cli.js";

const controller = new AbortController();
let signalExitCode: number | undefined;

/** Stops the server, so that no target is left running, and exits as the signal would. */
function stopOn(signal: NodeJS.Signals, exitCode: number): void {
  process.on(signal, () => {
    signalExitCode ??= exitCode;
    controller.abort();
  });
}

stopOn("SIGHUP", 129);
stopOn("SIGINT", 130);
stopOn("SIGTERM", 143);

const exitCode = await run(process.argv.slice(2), process, controller.signal);
process.exitCode = signalExitCode ?? exitCode;
