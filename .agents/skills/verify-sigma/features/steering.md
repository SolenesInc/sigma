# Steering

A person redirects Sigma mid-run without stopping it. While Sigma works, Enter
steers, and `Tab` switches the prompt to queueing and back; a steering prompt shows as
`steering · <text>` and reaches the model at its next step, inside the same
run, instead of waiting for the run to end.

## Sub-features

- `steer-toggle` sends a prompt typed while Sigma works as a steer, under the
  panel title `STEER · tab`; `Tab` switches the panel to `QUEUE · tab`, which
  queues, and back.
- `steer-show` shows a waiting steer as `steering · <text>`, to every client.
- `steer-place` places the steer after the step that was running and goes on
  in the same run.
- `steer-wire` steers with `conversation/submit` and `"steer": true`.
- `steer-claude` hands a steer to Claude Code as its next message in the same
  run, after each call's result, and again for a second steer.
- `steer-openai` places a steer after the last of a step's calls, before the
  model's next answer.

A waiting prompt can be switched between queueing and steering, or reworded,
in place: in the TUI with `Up` ([Queue](./queue.md) `queue-edit`), and on the
wire with `submission/update` (`queue-update`).

## How to get to it

### People

- Type in the TUI while it shows `WORKING` and the panel reads `STEER · tab`,
  and press Enter.

### Agents

- Call `conversation/submit` with `"steer": true` while a run works.
- The same on a ChatGPT or Claude conversation, while it works or waits for
  you to answer a call.

## Driving it with drive.ts

Preconditions:

- A run whose script is
  `[{"text": "slow one two three four five six seven eight", "delayMs": 500, "tool": {"name": "read", "input": {"path": "/etc/hosts"}}}, {"text": "steered reply"}]`.

- **Steer.** Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "steer", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say steer first`, `drive.ts r say steer 'go left' --steer`,
  which answers `{"submission":<n>}`, and
  `drive.ts r timeline steer --save steering.timeline.txt`: `ada: first`,
  the slow text streaming, such as `sigma: slow one  …`, then `── working` over
  `steer <n> by ada: go left`.
- **Steer in the TUI** (TUI-only, `steer-toggle`). In a fresh run with the
  same script, run `drive.ts r tui start`, `drive.ts r tui wait READY`,
  `drive.ts r tui type first`, `drive.ts r tui key Enter`,
  `drive.ts r tui wait 'STEER · tab'`, `drive.ts r tui key Tab`,
  `drive.ts r tui wait 'QUEUE · tab'`, `drive.ts r tui key Tab`,
  `drive.ts r tui wait 'STEER · tab'`, `drive.ts r tui type 'go left'`,
  `drive.ts r tui key Enter`, `drive.ts r tui wait 'steering · go left'`,
  `drive.ts r tui screen steering`. `WORKING`, the slow text streaming,
  `steering · go left`, and the `STEER · tab` panel.
- **Placed.** After **Steer**, run
  `drive.ts r timeline steer --until idle --timeout 20000 --unfolded --save steered.timeline.txt`:
  `ada: first`, `sigma: slow one two three four five six seven eight`,
  `▸ read(/etc/hosts) · done` over the file, then `ada: go left`, then
  `sigma: steered reply` and `── idle` with no steer under it. Without
  `--unfolded` the first stretch reads `▸ worked: 1 read · entries <from>-<to>`.
- **Committed.** Run `drive.ts r watch steer --save steered`. The view's
  entries run `sigma.user`
  `first`, a `pi.assistant` with the slow text and the call, its
  `pi.tool-result`, `sigma.user` `go left`, `pi.assistant` `steered reply`, and
  one `sigma.run_end`: one run, not two.
- **Wire.** In a fresh run with the same script, run `drive.ts r serve`, start
  a conversation with `rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`, and run
  `drive.ts r watch <id> --submit first --until run_end --timeout 20000 --save wire &`.
  Once its output holds a live word, run
  `drive.ts r rpc conversation/submit '{"conversation": "<id>", "requestId": "steer-1", "author": {"id": "bo", "name": "bo"}, "text": "go left", "steer": true}'`.
  The watch shows `go left` in `docs.pi.inbox.items` with `"mode": "steer"`,
  then the same entries as above (the steer's `sigma.user` entry is authored
  by `bo`), ending in one `sigma.run_end`.

- **Claude.** In a fresh run made with `drive.ts r up --fake-claude steer`,
  run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "steer", "provider": "claude", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  ``drive.ts r say steer 'Run the bash command `touch steered.txt` with the Bash tool, then reply with exactly: done'``
  and `drive.ts r timeline steer --until waiting --timeout 30000`:
  `▸ Bash(touch steered.txt) · waiting`. Then
  `drive.ts r say steer 'Also end your reply with the word BANANA.' --steer`
  and `drive.ts r timeline steer --save steering.timeline.txt`: `── waiting`
  over `approval <approval>: allow Bash(touch steered.txt)?` and
  `steer <n> by ada: Also end your reply with the word BANANA.`.
  `drive.ts r allow steer`, then
  `drive.ts r timeline steer --until idle --timeout 30000 --unfolded --save steered.timeline.txt`:
  `▸ Bash(touch steered.txt) · done · allowed by ada`,
  `ada: Also end your reply with the word BANANA.`, then `sigma: done` and
  `sigma: done BANANA`. `drive.ts r watch steer --save steered` has one
  `sigma.run_end` and the steer's `sigma.user` entry after the `pi.tool-result`,
  and `drive.ts r rpc conversation/list` shows `ended` `answered` with `said`
  `done BANANA`. In `evidence/fake-claude/log.ndjson`
  the steer is a second `user` frame sent to `"spawn": 0`, the process of the
  first prompt, with `"priority":"next"`; the first prompt's frame has none,
  and there is no `"spawn": 1`.
- **Claude, two steers** (`two_steers`). In a fresh run made with
  `--fake-claude two_steers`, start a conversation as above and run
  ``drive.ts r say steer 'Run the bash command `touch one.txt` with the Bash tool, then, as a separate call, run `touch two.txt` with the Bash tool, then reply with exactly: done'``.
  At `drive.ts r timeline steer --until waiting --timeout 30000`, which shows
  `▸ Bash(touch one.txt) · waiting`, run
  `drive.ts r say steer 'Also end your reply with the word BANANA.' --steer`
  and `drive.ts r allow steer`. `drive.ts r timeline steer --until waiting --timeout 30000`
  shows `ada: Also end your reply with the word BANANA.` after the first
  call's result and `▸ Bash(touch two.txt) · waiting`; run
  `drive.ts r say steer 'And start your reply with the word CHERRY.' --steer`,
  `drive.ts r timeline steer --save second-steer.timeline.txt`
  (`steer <n> by ada: And start your reply with the word CHERRY.` under
  `── waiting`) and `drive.ts r allow steer`. Then
  `drive.ts r timeline steer --until idle --timeout 30000 --unfolded --save two-steers.timeline.txt`:
  each steer's `ada:` row follows the result of the call that was running
  when it was sent, then `sigma:` answers `done` and `BANANA`, then
  `CHERRY`, `done` and `BANANA`. `drive.ts r watch steer --save two-steers`
  has one `sigma.run_end` and both steers' `sigma.user` entries before the
  answer. The log has both
  steers as `"priority":"next"` frames to `"spawn": 0`. The recording ends
  with a third prompt, `Reply with exactly: still here`, that Claude Code
  answered in the same process; Sigma starts a new Claude Code for every run,
  so sending it stalls and fails this step today. Stop after the answer, and
  run `drive.ts r interrupt steer` if you sent it.
- **OpenAI** (`steer_after_parallel_calls`). In a fresh run made with
  `drive.ts r up --fake-openai steer_after_parallel_calls`, run
  `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "steer", "provider": "openai", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say steer 'echo one and two'` and
  `drive.ts r timeline steer --until waiting --timeout 30000`: both
  `▸ bash(echo one) · waiting` and `▸ bash(echo two) · waiting` at once, each
  with its approval line under `── waiting`. Run
  `drive.ts r say steer 'and three' --steer` and
  `drive.ts r timeline steer --save steering.timeline.txt`
  (`steer <n> by ada: and three` under both approvals), then
  `drive.ts r allow steer` for the first call and `drive.ts r allow steer`
  for the second, and
  `drive.ts r timeline steer --until idle --timeout 30000 --unfolded --save steered.timeline.txt`:
  both calls `done · allowed by ada` over `one` and `two`,
  `ada: and three`, and `sigma: One, two, and three.`.
  `drive.ts r watch steer --save steered` has the `sigma.user`
  `echo one and two`, both calls and their results, the `sigma.user`
  `and three`, the answer and one `sigma.run_end`. In
  `evidence/fake-openai.ndjson` the first request is `as recorded` and holds
  no steer; the second holds both calls' outputs and then `and three`, and
  `differs` only in order: sigma sends both calls, then both outputs, where
  the recording paired each call with its output.

## Contexts

- **Provider.** With calls running, a steer reaches the model after all of them, before its next answer.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- steer-wire, steer-place: a steering prompt reaches sigma during the run instead of after it

Screen, `packages/sigma/test/screen.test.ts`:

- steer-toggle, steer-show: enter steers a prompt sent mid-run, tab switches to queueing and back, and the steer shows until it lands

Provider, `packages/sigma/test/openai.test.ts`:

- steer-openai: a steer sent while calls run reaches the model after all of them, before its next answer

Provider, `packages/sigma/test/claude.test.ts`:

- steer-claude: a steer sent while Claude works reaches Claude Code in the same run
- steer-claude: two steers each reach Claude Code after the result of the call that was running

Package, `packages/claude/test/claude.test.ts`:

- steer-claude: a steer sent between the results of parallel calls reaches Claude Code after both

## Gotchas

- A steer is placed when the model takes its next step, after the running
  call: the script's next step, or ChatGPT's next request. A run that ends
  before then runs the steer next, like a queued prompt.
- Replace `r` in the commands with your run id.
- On Claude, today, a steer reaches Claude Code only with a call result that
  arrives after it is sent. A steer sent after the run's last result waits in
  `steering · <text>` until the run ends, and then runs next like a queued
  prompt. What a real Claude Code does meanwhile is checked
  in With a real account.
- The Claude steps hold the run at an approval or a hook so that
  the steer lands inside the run; the fakes wait for a steer the recording
  has, whatever the timing, so a steer sent late stalls the run.
- `Tab` does nothing while Sigma is ready; the panel then reads `PROMPT`. A
  switch to queueing lasts across runs in that TUI, until `Tab` again.

## With a real account

What the recordings do not show is a real model acting on a steer. Follow
SKILL.md's "Real accounts" first, and run the first check before any step.

- **Claude.** Start with `drive.ts r up --real-claude`. Run
  `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "steer", "provider": "claude", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`
  and
  ``drive.ts r say steer 'Run the bash command `touch /tmp/sigma-verify/r/steered.txt` with the Bash tool, then reply with exactly: done'``.
  At `drive.ts r timeline steer --until waiting --timeout 120000` run
  `drive.ts r say steer 'Also end your reply with the word BANANA.' --steer`,
  then `drive.ts r allow steer`. Run
  `drive.ts r timeline steer --until idle --timeout 120000 --unfolded --save real-claude-steer.timeline.txt`.
  The final answer ends with
  `BANANA`, the steer's `sigma.user` entry sits between the `pi.tool-result` and
  the answer in `drive.ts r watch steer --save real-claude-steer`, and the
  conversation has one `sigma.run_end`. `ls /tmp/sigma-verify/r/steered.txt` shows
  the file. Needs no person once Claude Code is signed in.
- **Claude, a steer after the last result.** In the same run, start
  another conversation with
  `drive.ts r rpc conversation/start '{"id": "late", "provider": "claude", "approvals": "auto", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`
  and run
  ``drive.ts r say late 'Run `echo hi` with the Bash tool, then write a 300-word story about a gnome.'``.
  Once `drive.ts r timeline late --shows '▸ Bash(echo hi) · done' --timeout 120000`
  returns and the status is still `── working`, run
  `drive.ts r say late 'Now reply with exactly: BANANA' --steer`, and
  `drive.ts r timeline late --until idle --timeout 120000 --save real-claude-late-steer.timeline.txt`.
  Today's behaviour, which this
  checks: the story ends the first run, the steer's `sigma.user` entry follows that
  run's `sigma.run_end`, and a second run answers `BANANA`; `drive.ts r watch late --save real-claude-late-steer` shows two `sigma.run_end`s. Report what the timeline and
  the watch show if they differ: a steer folded into the story, a steer that
  never runs, or a run that does not end.
- **ChatGPT.** Start with `drive.ts r up --openai-kept`. Run
  `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "steer", "provider": "openai", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`
  and
  ``drive.ts r say steer 'Run `echo one` and then `echo two` with the bash tool, one call at a time, then say what they printed.'``.
  At the first `drive.ts r timeline steer --until waiting --timeout 120000`
  run `drive.ts r say steer 'Also end your answer with the word BANANA.' --steer`,
  then `drive.ts r allow steer --timeout 120000` for each call, `echo one`
  and then `echo two`, and
  `drive.ts r timeline steer --until idle --timeout 120000 --unfolded --save real-openai-steer.timeline.txt`.
  The final
  answer ends with `BANANA`, and `watch` shows one `sigma.run_end` with the
  steer's `sigma.user` entry after the first `pi.tool-result` and before the
  answer. Needs no person once the sign-in is kept.
