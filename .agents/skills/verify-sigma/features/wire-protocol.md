# Wire protocol

Every client speaks newline-delimited JSON-RPC 2.0 over the home's
`sigma.sock`. A new client starts from the schema Sigma prints and says hello
with `initialize`. A watch whose client stops reading is ended so it can
never slow the server, and a client that hangs up, even mid-answer, just
leaves: the server logs no error for it.

## Sub-features

- `wire-schema` prints the protocol's JSON Schema and version.
- `wire-initialize` answers a client with the server's version and protocol 9,
  the version of attn's app-server contract, whichever protocol the client asked for, and
  the server's process ID `pid`, so a client can end a server that does not
  stop.
- `wire-malformed` answers a call with missing fields with an error that names
  the field.
- `wire-dropped` ends a watch that leaves 4096 changes unread with a
  `FellBehind` error and its `limit`; the connection stays open.
- `wire-hangup` ends the connection of a client that hangs up while the
  server is still writing to it the way a clean close does: no error in the
  server's log, and other clients carry on.
- `wire-unknown` says so when a client watches a conversation that does not
  exist.
- `wire-errors` gives every error a readable `message`: a protocol error says
  what went wrong in its own words, such as `no conversation nope`, and a call
  the server cannot take (params that do not decode, a method it lacks, a
  fault) says it in the fault's words; `data` keeps the cause.

## How to get to it

### People

- Run `sigma schema`.

### Agents

- Call `initialize` on the home's socket.
- Build a client from `schema/sigma.schema.json`.

### Triggers

- A client closes its socket, as `drive.ts`'s `timeline` does once it prints,
  while the server is still sending it something.

## Driving it with drive.ts

Preconditions:

- A fresh run with no script.

- **Schema.** Run `drive.ts r sigma schema`: exit 0, and stdout is JSON titled
  `Sigma protocol` with its `protocol` number and `methods`. No server starts
  (`doctor` still shows `none running`), and the saved stdout, between
  `--- stdout` and `--- stderr`, is the same text as
  `schema/sigma.schema.json`.
- **Initialize.** Run `drive.ts r serve`, then
  `drive.ts r rpc initialize '{"client": "verify", "version": "1", "protocol": 1}'`,
  then the same with `"protocol": 8`: each a result with the server's
  `version`, the `protocol` that `sigma schema` printed, `8`, and the
  `pid` that `doctor` shows for the server.
- **Malformed.** Run `drive.ts r rpc initialize '{"client": "verify"}'`: exit
  1, and an `error` whose message names `version`.
- **Errors.** With the server up, run
  `drive.ts r rpc conversation/continue '{"author": {"id": "ada", "name": "ada"}, "conversation": "nope"}'`: an
  `error` whose `message` is `no conversation nope` and whose `data` holds the
  `NoSuchConversation` failure.
  `drive.ts r rpc conversation/configure '{"conversation": "nope", "author": {"id": "ada", "name": "ada"}, "maxTurns": 0}'`:
  `"message": "Expected a value greater than or equal to 1\n  at [\"maxTurns\"]"`.
  `drive.ts r rpc conversation/frobnicate '{}'`:
  `"message": "Unknown request tag: conversation/frobnicate"`. No message is
  JSON.
- **Hang up.** In a run made with `--script` whose one step is a long `text`
  with `"delayMs": 10` (400 words, `word1` to `word400`), run
  `drive.ts r serve`,
  `drive.ts r rpc conversation/start '{"cwd":"/tmp","author":{"id":"ada","name":"ada"}}'`,
  whose reply names `<id>`, and `drive.ts r say <id> go`. Each
  `drive.ts r timeline <id>` is a client that watches, prints and hangs up
  while the server still streams the answer to it: run
  `drive.ts r timeline <id> --shows word20 && drive.ts r timeline <id> --save mid-answer.timeline.txt`,
  whose print ends with the streaming answer and `── working`, then
  `drive.ts r rpc server/stop --timeout 20000`. Save the server's window with
  `tmux -L sigma-verify-r capture-pane -p -J -S - -t serve`: it holds only
  `sigma 0.1.0 serving ...` and `sigma stopping once its runs settle`, no
  `ERROR` line.
- **Proof.** Keep the saved `sigma schema` output and both `rpc` answers from
  `steps.log`, and the saved server window.

## Contexts

None.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- wire-dropped: a client that stops reading is dropped while the others keep up
- wire-hangup: a client that hangs up while the server still writes to it is not logged as an error
- wire-unknown: watching a conversation that does not exist says so
- wire-initialize: a client is answered with the server's version, protocol 9 and process ID, whether it asks for 9 or, as an older attn does, for 8, 7, 6, 5, 4, 3, 2 or 1
- wire-malformed: a call missing a field is answered with an error that names it, and the connection goes on
- wire-errors: every error a call answers says what went wrong in its message, a fault included, and keeps the cause in its data

Stack, `packages/sigma/test/stack.test.ts`:

- wire-schema: sigma schema prints the protocol's schema, the one committed beside the code
- answer-exec, wire-dropped: a sigma exec whose prompt waits, runs and ends while exec is dropped still prints the answer and exits 0
- answer-exec, wire-dropped: a sigma exec dropped while an earlier prompt runs prints only its own answer
- answer-exec, wire-dropped: a sigma exec too slow for the run watches again when dropped, prints every call it missed, and exits 0
- worker-exec, wire-dropped: a sigma exec dropped while its conversation starts a worker denies the worker's call after reconnecting

## Gotchas

- `drive.ts` has no way to make a client stop reading, so `wire-dropped` is
  covered by its wire test only.
- On macOS a client hanging up mid-answer rarely makes the server write to a closed
  socket: it reads the hang-up first, so the **Hang up** drive is clean even
  without the fix. The `wire-hangup` tests make the server write after the
  client is gone, and are the proof that tells the two apart.
- `initialize` does not refuse a client that sends another protocol number; a
  client has to compare the answer itself. `sigma exec` does not call it.
- A client handles `FellBehind` by watching again with `window.from` set to
  the entry after the last it holds. The socket does not close, so waiting
  for it to close never notices.
- After a protocol change, run `bun run schema` and commit
  `schema/sigma.schema.json`.
