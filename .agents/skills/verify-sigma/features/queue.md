# Queue

A prompt sent while Sigma works does not interrupt it. It waits in the
conversation's inbox as a follow-up that every client sees, and runs as its
own run when the current one ends, in the order sent.

## Sub-features

- `queue-show` shows a prompt sent while Sigma works in the timeline's state,
  as `follow-up <n> by <author>: <text>` under `── working`, to every client,
  until it runs.
- `queue-run` runs it after the current run ends, answered or failed, and
  removes it from the queue. A run whose task faults on a bug withdraws the
  prompts queued behind it instead, each marked `sigma.withdrawn`.
- `queue-shared` shows the inbox to a second client.
- `queue-idempotent` queues a submission once however often its `requestId`
  is sent.
- `queue-update` changes a waiting prompt's text, its mode (steering or
  queueing) or both in place: it keeps its id, its `requestId` and its place in
  the queue, and the `sigma.user` entry it runs as names who changed it as
  `editedBy`. A prompt the run already took in answers `already_placed`, one
  whose run ended `settled`, and neither changes.

## How to get to it

### People

- Run `sigma exec --conversation <id> '<prompt>'` while that conversation
  works: the prompt waits as a follow-up, and `exec` prints its answer once it
  runs.

### Agents

- Call `conversation/submit` while a run works.
- Call `submission/update` with `conversation`, `author`, `submission` (an id
  from the view's `pi.inbox` items) and `text`, `steer` or both, while it waits.

## Driving it with drive.ts

Preconditions:

- A run whose script is
  `[{"text": "slow one two three four five six seven eight", "delayMs": 1000}, {"text": "fast reply"}]`.

- **Queue a prompt.** Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "queue", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say queue first` and `drive.ts r say queue second`, which
  answers `{"submission":<n>}`, then
  `drive.ts r timeline queue --save waiting.timeline.txt`: `ada: first`, the
  slow answer streaming once its first word is in, such as
  `sigma: slow one  …`, then `── working` over
  `follow-up <n> by ada: second`. Sent from the CLI instead, as
  `drive.ts r sigma exec --conversation queue second` while `first` works,
  the timeline shows the same `follow-up <n> by ada: second`, and `exec` exits
  0 with stdout `fast reply` once it ran.
- **Shared.** While it waits in the inbox, run
  `drive.ts r watch queue --save waiting`. The
  view's `docs.pi.inbox.items` holds `second` with `"mode": "followUp"`, and
  `docs.pi.live.run` is set while the run works. `conversation/list` does not
  show the inbox.
- **Runs in order.** Run
  `drive.ts r timeline queue --until idle --timeout 20000 --save drained.timeline.txt`:
  `ada: first`, `sigma: slow one two three four five six seven eight`,
  `ada: second`, `sigma: fast reply`, and `── idle` with no follow-up
  under it. A second `drive.ts r watch queue --save after` shows the
  `sigma.run_end` of `first` before the
  `sigma.user` entry of `second`, and `drive.ts r rpc conversation/list` shows the
  conversation's `ended` as `answered` with `said` `fast reply`.
- **Wire.** In a fresh run with the same script, run `drive.ts r serve`, start
  a conversation with `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`,
  and run
  `drive.ts r watch <id> --submit first --until run_end --timeout 25000 --save wire &`.
  While `first` streams, send `second` twice with the same `requestId` and
  `third` once, each as
  `drive.ts r rpc conversation/submit '{"conversation": "<id>", "requestId": "q-1", "author": {"id": "bo", "name": "bo"}, "text": "second"}'`
  (`q-2` and `third` for the last). The two `q-1` calls answer with the same
  `submission`. A `drive.ts r watch <id>` while `first` still streams has
  `docs.pi.inbox.items` of `second` then `third`, both `"mode": "followUp"`,
  each carrying a `sigma.user` entry with `{"author": {"id": "bo", "name": "bo"}}`. Once the runs
  settle, a fresh `watch <id>` shows `sigma.user` `first`, `pi.assistant`
  `slow one two three four five six seven eight`, `sigma.run_end`, `sigma.user`
  `second`, `pi.assistant` `fast reply`, `sigma.run_end`, `sigma.user` `third`,
  `pi.assistant` `You said: third` (the script has run out, so Sigma echoes)
  and `sigma.run_end`: `second` once, and an empty inbox.

- **Update.** In a fresh run with the same script, run `drive.ts r serve`,
  start a conversation as in **Wire**, and run
  `drive.ts r watch <id> --submit first --until run_end --timeout 25000 --save update &`.
  While `first` streams, send `second` and `third` with `conversation/submit`
  (`requestId` `q-1` and `q-2`, author `bo`), then change `second` with
  `drive.ts r rpc submission/update '{"conversation": "<id>", "submission": <n>, "author": {"id": "cy", "name": "cy"}, "text": "second, edited", "steer": true}'`.
  It answers `{"result": "updated"}`, and `drive.ts r watch <id>` shows
  `docs.pi.inbox.items` of `second` then `third` under their own ids, `second`
  with `"mode": "steer"`, its text `second, edited` and `requestId` `q-1`.
  Updating `first`, which runs (its id is in `docs.pi.live.run.inputs`),
  answers `already_placed`. Once the runs
  settle, the `sigma.user` entry of `second, edited` has `author` `bo` and
  `editedBy` `cy`, and the transcript holds no `sigma.withdrawn` entry; updating
  `first` now answers `settled`.
- **After a failure.** In a fresh run whose script is
  `[{"text": "one two three four five six seven eight", "delayMs": 1000, "fail": "provider went away"}, {"text": "fast reply"}]`,
  queue `second` behind `first` as in **Queue a prompt**, then run
  `drive.ts r timeline queue --until idle --timeout 20000 --save after-failure.timeline.txt`:
  `sigma: one two three four five six seven eight`, then
  `✗ failed: provider went away`, then `ada: second` and `sigma: fast reply`,
  and `── idle` with no follow-up under it.

## Contexts

- **Second client.** The inbox shows to every client.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- queue-idempotent: submitting again with the same request id is answered once
- queue-run: prompts sent while sigma is working wait and run in order, each to its own end
- queue-update: a queued prompt changes its text and its mode in place, keeping its place, and one already run cannot change
- queue-run: a prompt sent while sigma works runs after the run fails, instead of waiting for another prompt
- submit-author, queue-shared: every client sees who wrote each prompt, while it waits and once it runs

Wire, `packages/sigma/test/timeline.test.ts`:

- queue-show, steer-show: a steer and a follow-up sent while sigma works wait where another client reads them, by who sent them, until each runs

Package, `packages/harness/test/harness.test.ts` (no wire test can make a run task fault):

- queue-run: an input queued behind a run whose task faults is withdrawn, unless afterFailedRun keeps it

Provider, `packages/sigma/test/claude.test.ts`:

- queue-run: a prompt sent while Claude works runs once Claude answers, resuming the same session

## Gotchas

- Replace `r` in the commands with your run id.
- A scripted run needs no account: Claude is a fake that is signed in, so
  `providers/list` shows it ready.
- `say` sends a follow-up; `say --steer` sends a steer, a different feature
  ([Steering](./steering.md)).
- Each `drive.ts` call takes a few hundred milliseconds, so the first answer
  has to take seconds for the queued state to still be there when you look.
