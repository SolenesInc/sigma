# Reopen and resume

`sigma exec --conversation <id>` goes on with a conversation that already
exists, and a fresh view of it shows the same transcript. A client that loses
its connection watches again from the newest entry it held and misses nothing.

## Sub-features

- `reopen-continue` continues a reopened conversation with a new prompt.
- `chosen-id` starts a conversation with an id that names none yet, when
  `sigma exec --conversation <id>` sends its first prompt, and continues it
  on the next.

## How to get to it

### People

- Run `sigma exec --conversation <id> '<prompt>'`, or `-c <id>`.

### Agents

- Run `sigma exec --conversation <id> '<prompt>'`, or `-c <id>`.
- Call `conversation/watch` with a `window` whose `from` is the newest entry the client holds.

## Driving it with drive.ts

Preconditions:

- A fresh run with no script.

- **Continue.** Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"cwd":"/tmp","author":{"id":"ada","name":"ada"}}'`
  (its reply names `<id>`), `drive.ts r say <id> 'remember me'` and
  `drive.ts r timeline <id> --until idle`, then run
  `drive.ts r sigma exec --conversation <id> again`. Exit 0, stdout
  `You said: again`, and
  `drive.ts r timeline <id> --until idle --save continued.timeline.txt`
  shows the new exchange after the old: `ada: remember me`,
  `sigma: You said: remember me`, `ada: again`, `sigma: You said: again`
  over `── idle`. The timeline is a fresh client.
- **Resume.** Run `drive.ts r watch <id> --save before` and take the `id` of
  the view's last entry, the `sigma.run_end` of `again`. Run
  `drive.ts r sigma exec --conversation <id> later`, then
  `drive.ts r watch <id> --from <entry id> --save since`. Its view's
  `entries` start at that entry, then hold `later`'s `sigma.user`,
  `pi.assistant` and `sigma.run_end`, and nothing earlier.
- **Chosen id.** In a fresh run, run `drive.ts r sigma exec -c picked-1 'first words'`
  and `drive.ts r sigma exec -c picked-1 again`: `You said: first words`, then
  `You said: again`, each exit 0. `drive.ts r rpc conversation/list` shows one
  conversation, `"id": "picked-1"`, whose `ended.said` is `You said: again`.

## Contexts

- **Server restart.** A reopened conversation shows the same committed transcript.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- reopen-continue: a conversation reopened from a new server and connection goes on with a new prompt

Stack, `packages/sigma/test/stack.test.ts`:

- chosen-id: sigma exec --conversation starts a conversation with an id it does not name yet, and continues it
- reopen-continue: sigma exec --conversation continues a conversation by its number, and a chosen one keeps its id

## Gotchas

- A watch that leaves 4096 changes unread ends with `FellBehind`, and the
  client watches again from the newest entry it holds. `drive.ts` cannot
  pause a `watch` to fall behind, so this is guarded by the wire test
  `wire-dropped` in `packages/sigma/test/wire.test.ts`.
