# @sigma/agy

Antigravity's `agy` as a harness of the hosted run (`@sigma/hosted`), over the Agent Client Protocol (`agy acp`):
JSON-RPC on the process's stdio. `agyAdapter(settings, bridge)` is the adapter, whose runs are `agy.run` tasks; `agyAccount` is
an `agy` instance's account. Measured against `agy` 1.5.13.

- `src/acp.ts`: one `agy acp` process: requests, answers, notifications and agy's own requests, in order, and the
  process's exit with the tail of its stderr. Sigma tells `agy` it has no file system and no terminal, so `agy` uses
  its own.
- `src/hook.ts`: the Stop hook sigma gives every session, a folder of its own passed as `additionalDirectories`, whose
  `.agents/hooks.json` runs a script that writes the session id of each Stop to a FIFO the adapter reads, and then holds
  `agy` until the adapter is done with that Stop. The FIFO is not `agy`'s stdout and can be read first, so the
  adapter asks `agy` a method it does not know (`sigma/place_stop`) and handles the Stop at the answer, which follows
  everything `agy` said before it; the hold keeps what `agy` says after the Stop from coming before that answer. `agy` fires
  Stop at the end of an ordinary turn and of one it began by itself, but not of a turn ended by a denial or
  `session/cancel`, and its own subagents' Stops carry their own session ids.
- `src/process.ts`: one `agy` process as the hosted run's connection. It opens a fresh session (`session/new`, with
  the conversation's instructions as `_meta.antigravity.systemPrompt.append`) or loads one (`session/load`, dropping
  the updates the load replays), then sets `model` and `thought_level` after every open. It never changes `agy`'s
  mode. Its translation: message chunks are what was said, a tool call is a sighted call
  (`beforeRun`), a permission request is `approve` (`allow_once` or `reject_once`; a denial is committed as the call's
  result), and a prompt's result is the turn-over with what it spent. A call still running at the turn-over is a job,
  whose `completed` or `failed` is its end; anything `agy` says while no turn is open is a turn it began by itself,
  which the Stop hook ends. An idle stop cancels the session; closing sends `session/close`. A conversation on a
  target other than `local` is refused, since `agy`'s tools act where `agy` runs.
- `src/bridge.ts`: sigma's own tools (`ProcessConfig.own`) over MCP (D14). Each process serves them on a unix socket
  in the folder the adapter is given (the home's `bridges/`), and offers `agy` one stdio MCP server, `sigma`, whose
  command pipes to that socket (`sigma mcp-bridge <socket>`). `agy` names them `mcp_sigma_<name>`, asks permission for
  each call, which the process allows at once since the tool's task asks a person (F18), and then sends a `tools/call`
  with no call id, which the process pairs with the call it announced by name and arguments, less the `toolSummary`
  `agy` adds to every announced call, and runs through `runOwn`. A call from one of `agy`'s own subagents, under
  another conversation id, is refused. The adapter's `ownToolLimit` is 150 s: `agy` cuts an MCP call at 180 s (F28).
- `src/account.ts`: whether `agy` is installed and signed in and which models and thinking levels it offers, from a
  probe that initializes and opens one session; signing out asks `agy` over ACP (`logout`). Each waits 30 s at most.
- `src/login.ts`: signing in is `agy`'s own: sigma runs `agy acp --login` over pipes with `SSH_CONNECTION` set, the
  only way `agy` 1.5 asks for a pasted code instead of opening a browser, shows the Google link it prints as a
  `paste_code` interaction, and writes it the code a person pastes. Sigma never holds Google's tokens.
- `src/install.ts`: sigma's own `agy`, for a machine whose PATH has none. It reads Google's manifest for the platform
  (`linux` or `darwin`, `amd64` or `arm64`, `_musl` on a musl Linux), downloads the archive it names, checks it
  against the manifest's sha512, and moves the one program in it, `antigravity`, into the home's `runtime/agy`, last,
  so a failed or stopped install leaves none. An `agy` on PATH wins over it (`commandOf`); `agy` updates itself in
  place, so sigma downloads only when there is none. Removing it deletes `runtime/agy`, and is refused while an install
  runs.

`packages/sigma/test/agy-install.test.ts` drives the install against a fake of Google's downloads.
`packages/sigma/test/agy.test.ts` drives it over the wire with sigma's fake `agy` replaying `fixtures/agy`, recorded by
`packages/sigma/test/support/record-agy-fixtures.ts`.
