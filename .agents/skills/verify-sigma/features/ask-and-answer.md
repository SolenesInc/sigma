# Ask and answer

A person or an agent sends a prompt, with `sigma exec` or over the wire, and
Sigma answers under its own name. The words stream in while Sigma works, and
every client of the conversation sees the same words and the same committed
message. `sigma exec` prints the answer and exits 0, or 1 when the run fails.

## Sub-features

- `answer-failed` a model failure is recorded after what was said, and the conversation goes idle.
- `answer-exec` prints the answer on stdout and exits 0. An exec too slow
  for the run, dropped with `FellBehind`, watches again and reads the entries
  it missed, so every call still prints.
- `answer-exec-fail` prints what was said, reports the failure on stderr and
  exits 1.
- `answer-wire` submits over the protocol and sees the `sigma.user` entry, live
  text, the `pi.assistant` entry and the `sigma.run_end` entry as changes.
- `answer-shared` shows a run one client started to a second client.
- `submit-author` names who wrote each prompt: the `author`, `{id, name}`, of
  `conversation/submit` is on the prompt while it waits in the inbox and on its
  entry once it runs, for every client.
- `answer-author` names `exec`'s messages after `SIGMA_AUTHOR_ID` and
  `SIGMA_AUTHOR_NAME`, else `USER`, else the system's user name, so the
  timeline reads `<name>: <prompt>` ([Authors](./authors.md)).

## How to get to it

### People

- Run `sigma exec '<prompt>'`.

### Agents

- Run `sigma exec '<prompt>'`.
- Call `conversation/submit` on the home's socket, naming its `author`.

## Driving it with drive.ts

Preconditions:

- A fresh run with no script, so Sigma answers `You said: <prompt>`; for
  `answer-exec-fail`, a run whose script is
  `[{"text": "half an ", "fail": "provider went away"}]`.
- Claude is the `models` recording, a signed-in fake; no run here starts a
  real Claude Code.

- **Shared.** In a fresh run, run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "shared", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`
  and `drive.ts r say shared 'hello sigma'`, then, as a second client,
  `drive.ts r timeline shared --until idle --save shared.timeline.txt`:
  `ada: hello sigma`, `sigma: You said: hello sigma` and `── idle`.
  `drive.ts r watch shared --save shared`: the first view's `entries` hold
  `sigma.user`, a `pi.assistant` with `You said: hello sigma`, and a
  `sigma.run_end` with `"outcome": "answered"`.
- **Exec.** Run `drive.ts r serve`, `drive.ts r client` and
  `drive.ts r sigma exec 'hello there'`. Exit 0, stdout
  `You said: hello there`, empty stderr. `drive.ts r rpc conversation/list`
  names the conversation `exec` started, and `drive.ts r timeline <id>`
  reads `ada: hello there` and `sigma: You said: hello there`
  (`answer-author`: `drive.ts` sets `USER=ada`).
- **Exec fails.** In the failing run, run `drive.ts r sigma exec go`. Exit 1,
  stdout `half an `, stderr `provider went away`. A prompt `exec` sent
  while another run works, which an interrupt withdraws, ends `exec` with exit 1 and
  `the prompt was withdrawn before it ran`.
  `exec` learns this, and every other way its prompt ends, from the entries
  committed under its `requestId` (`sigma.user`, then that run's
  `sigma.run_end`, or `sigma.withdrawn`), also after it watches again.
- **Wire.** Run `drive.ts r serve`, then
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'` and take its `id`, then
  `drive.ts r watch <id> --submit 'tell me about the queue and the steering' --until run_end --save wire`.
  The lines show the view, then the submit reply and one `change` per commit:
  `sigma.user` spliced into `entries`, live words as `"a"` ops on
  `docs.pi.live.generation.message`, then `pi.assistant` and `sigma.run_end`.
  The reply and the `sigma.user` change come in either order.

## Contexts

- **Second client.** Every client sees the prompt and the same answer.
- **Server restart.** A run the crash cut off finishes when the server returns, as [Crash recovery](./crash-recovery.md) says.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- answer-wire, answer-shared: every client of a conversation sees the prompt, the answer and how the run ended
- answer-failed: a model failure is recorded after what was said and the conversation goes idle
- submit-author, queue-shared: every client sees who wrote each prompt, while it waits and once it runs

Stack, `packages/sigma/test/stack.test.ts`:

- mode-print, answer-exec, server-on-demand: sigma exec starts a server, prints the answer and exits 0
- mode-print, answer-exec-fail: sigma exec exits 1 and says why when the run fails
- answer-exec-fail: sigma exec exits 1 when an interrupt withdraws its queued prompt, instead of waiting for good
- answer-exec: sigma exec whose prompt waits behind a run that fails prints its answer, instead of waiting for good
- answer-exec, wire-dropped: a sigma exec whose prompt waits, runs and ends while exec is dropped still prints the answer and exits 0
- answer-exec-fail: sigma exec exits 1 when one interrupt withdraws its prompt among more than its window holds
- answer-exec-fail, wire-dropped: a sigma exec dropped while an interrupt withdraws its queued prompt exits 1 and says so
- answer-exec, wire-dropped: a sigma exec dropped while an earlier prompt runs prints only its own answer
- answer-exec, wire-dropped: a sigma exec too slow for the run watches again when dropped, prints every call it missed, and exits 0
- answer-author, author-launch: sigma exec acts as SIGMA_AUTHOR_ID and SIGMA_AUTHOR_NAME, else as USER, else as the system's user name

## Gotchas

- `drive.ts` sets `USER=ada`, which is why `exec`'s messages read `ada:`.
- `exec` starts a new conversation each time unless given
  `--conversation <id>`.
- `watch --until run_end` only looks at changes after the first view. To see a
  run that already ended, read the first view instead.
- Live text is committed at most every 100 ms. The echo of a prompt of two or
  three words finishes sooner and commits its `pi.assistant` with no live text
  before it; a longer prompt, or a script with `delayMs`, shows live text
  arrive.
- A failed run ends with a `sigma.run_end` of `"outcome": "failed"` and its `message`; the
  timeline shows it as `✗ failed: <message>`.
