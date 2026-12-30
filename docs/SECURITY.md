# Security

To report a vulnerability, follow [the security policy](../SECURITY.md).

## Threat model

The agent that sends the messages is not trusted. The person who starts the server is, and so are the Makefile, the
allow-list and the `make` program found in the `PATH`.

| Risk | Control |
|---|---|
| Running something else | The target must be in the allow-list, has only letters, digits, `_`, `.`, `/` and `-`, and does not start with `-`. `make` is started without a shell and with `--` before the target. |
| Changing what a target does | A call with arguments is refused. `MAKEFLAGS`, `GNUMAKEFLAGS`, `MFLAGS`, `MAKELEVEL` and `MAKEFILES` are removed from the environment of `make`. |
| A target that does not end | It is killed with its children after the time limit, when the client cancels and when the server stops. |
| Filling the memory | Messages over 1 MiB are dropped as they arrive; the output, the allow-list and the pending calls (100) have limits; the server stops reading while the client does not read its answers. |
| Acting without a trace | Each call leaves an audit line. When the log cannot be written, no other target runs. |
| Network access | The server imports no network module and opens no socket. |

## What it does not protect

- **What a recipe does.** A target runs with your user's rights and environment variables: it can use the network,
  read your files and start programs. Offer an agent only targets you would let it run unattended. A target that runs
  code the agent can edit, such as the tests of the project it works on, lets the agent run any code.
- **The files the server reads.** An agent that can write to the Makefile can change every target, and one that can
  write to the allow-list can add targets for the next start. Keep them out of its reach.
- **The output.** It goes to the agent as it is, secrets included, and can hold text that tries to direct the agent.
- **Processes that leave the group.** On POSIX systems, a process that starts its own session survives the kill. On
  Windows, a background process left by a target that ended normally is not killed, and stopping the server with
  `SIGTERM` ends it at once, without stopping the running target.
- **The audit log itself.** It is not signed, encrypted or rotated. The command always writes one, to standard error by
  default, and creates the file of `--audit-log` readable only by its owner on POSIX systems. The library writes one
  only when it gets an `auditStream`. The log has target names, not output.
- **Who sends the messages.** There is no authentication: whoever can write to the standard input can call any allowed
  target.
