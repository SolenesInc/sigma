# Interrupt

A client stops Sigma mid-answer. The words said so far stay in the transcript,
the run ends interrupted, and the conversation goes idle, ready for the next
prompt. Any client can interrupt any conversation's run.

## Sub-features

- `interrupt-wire` stops it with `conversation/interrupt` from another client.
- `interrupt-idle` stops the background jobs still going on under an idle
  conversation: `conversation/interrupt` with no run stops every
  hosted background job (Claude Code's background subagents and commands) on
  that conversation, and never crosses a worker boundary. Workers are
  independent trees, stopped by `stop_worker` or by interrupting the worker's
  own conversation. Stopping a run leaves its hosted background jobs and
  workers going.
- `background-count` lists each hosted background job working under the
  conversation in the timeline's state, as `job <kind>: <title>` under the
  status line, beside its runs and while it is idle, until the job ends or is
  stopped.
- `interrupt-withdraw` withdraws the prompts waiting in the inbox: each leaves
  the inbox without running, and the transcript gets a `sigma.withdrawn` entry
  naming its `requestId`, so a client that lost its watch learns the prompt's
  fate from entries alone. A prompt sent after the interrupt, while the run
  still stops, waits and runs once it stopped. `conversation/interrupt`
  answers `{"withdrawn": [...]}`: each person's prompt it withdrew from this
  conversation's inbox, oldest first, as `{submission, requestId, author, text}`,
  taken in the commit that withdrew them, so a steer a run took in at a boundary
  is never listed. The `sigma.interrupted` entry of that commit holds the same
  list as `withdrawn`, with the `requestId` the client gave the interrupt, and
  the interrupted notice row carries both. A client whose answer was lost finds
  its stop's row by that `requestId` and gives the prompts back from it.

## How to get to it

### People

None.

### Agents

- Call `conversation/interrupt` with the conversation's id and `author`; it
  answers the prompts it withdrew (`interrupt-withdraw`).

## Driving it with drive.ts

Preconditions:

- A run whose script is
  `[{"text": "one two three four five six seven eight nine ten", "delayMs": 300}]`.

- **Committed.** Run `drive.ts r serve`,
  `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "count", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say count count`, `drive.ts r timeline count --until working`
  (the answer streaming, such as `sigma: one two  …`) and `drive.ts r interrupt count`, which
  answers `{"withdrawn":[]}`. Then
  `drive.ts r timeline count --until idle --save interrupted.timeline.txt`:
  `ada: count`, `◆ ada interrupted`, `sigma: ` over the words said so far,
  ending before `ten`, then `✗ interrupted: aborted` and `── idle`.
  `drive.ts r watch count --save interrupted`: the view holds a
  `pi.assistant` entry whose text ends before `ten`, with
  `"stopReason": "aborted"`, then a `sigma.run_end` entry with
  `"outcome": "interrupted"`.
- **Wire.** In a fresh run with the same script, run `drive.ts r serve`, start
  a conversation with `rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`, and run
  `drive.ts r watch <id> --submit count --until run_end --save wire &` in the
  background. Once its output holds a live word such as `"two "`, run
  `drive.ts r rpc conversation/interrupt '{"author": {"id": "ada", "name": "ada"}, "conversation": "<id>"}'`. The
  watch ends on a `pi.assistant` entry with what was said and
  `"stopReason": "aborted"`, then `sigma.run_end` with
  `{"outcome": "interrupted", "message": "aborted"}`.
- **Run, then background jobs** (`--fake-claude bash_background_stopped`).
  Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "jobs", "provider": "claude", "approvals": "auto", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say jobs 'Use the Bash tool with run_in_background set to true to run: sleep 600. Do not wait for it. Reply with exactly: started'`
  and
  `drive.ts r timeline jobs --until idle --timeout 30000 --save started.timeline.txt`:
  `▸ Bash(sleep 600) · done · in background working`, `sigma: started`, then
  `── idle` with `job command: Sleep 600 seconds in background` under it. `drive.ts r say jobs 'Use the Bash tool to run: sleep 30. Then reply with exactly: slept'`
  and `drive.ts r timeline jobs --until working --save working.timeline.txt`:
  `── working` with the same job under it; the recording's
  `▸ Bash(sleep 30)` reads `failed`, Claude Code having refused a
  standalone sleep, and the run works on. `drive.ts r interrupt jobs` and
  `drive.ts r timeline jobs --until idle --save interrupted.timeline.txt`:
  `◆ ada interrupted`, `✗ interrupted: aborted`, `── idle`, and the job
  still under it. `drive.ts r interrupt jobs` again and
  `drive.ts r timeline jobs --save stopped.timeline.txt`: a second
  `◆ ada interrupted`, no job under `── idle`, and the call reads
  `▸ Bash(sleep 600) · done · in background stopped`. A background call that
  a work row folds unfolds without its job (G5).
- **Withdraw.** In a fresh run with the same script, run `drive.ts r serve`,
  start a conversation, and run
  `drive.ts r watch <id> --submit count --until run_end --save withdraw &`.
  Once its output holds a live word, run
  `drive.ts r rpc conversation/submit '{"conversation": "<id>", "requestId": "waiting-1", "author": {"id": "ada", "name": "ada"}, "text": "then this"}'`,
  then `conversation/interrupt` with `"requestId": "stop-1"`. The watch shows
  `pi.inbox` holding the prompt, then one change that empties it and adds
  `sigma.withdrawn` with `{"requestId": "waiting-1"}` and `sigma.interrupted`
  with `"requestId": "stop-1"` and the same `withdrawn` list as the reply,
  before `sigma.run_end` `interrupted`. The `conversation/interrupt` reply
  lists
  `{"submission": <id>, "requestId": "waiting-1", "author": {"id": "ada", "name": "ada"}, "text": "then this"}`.
  `drive.ts r rpc timeline/rows '{"conversation": "<id>"}'` answers the
  interrupted notice row with `"requestId": "stop-1"` and that list.

## Contexts

- **Second client.** Any client can interrupt, and every client sees the run end `interrupted`.
- **Claude.** Stopping a Claude run interrupts Claude Code's turn and keeps its process for the next prompt, in [Claude](./claude.md) `claude-stop`.
- **Workers.** Stopping a parent, running or idle, leaves its workers working; `stop_worker` or interrupting the worker's own conversation stops it (`worker-interrupt`).
- **Claude jobs.** Stopping a Claude run leaves the background commands Claude Code started working, and `conversation/interrupt` on the idle conversation stops them through Claude Code's `stopTask`; Claude Code stops its background subagents with the run. See [Claude](./claude.md) `claude-job-cut-off`.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- interrupt-wire: interrupting keeps what sigma already said and marks the run interrupted
- interrupt-withdraw: interrupting withdraws the prompts that wait, and the transcript names each by its requestId
- interrupt-withdraw: the interrupt answers which prompts it withdrew, each with its id, requestId, author and text, oldest first
- worker-interrupt, interrupt-idle: interrupting a conversation, running or idle, leaves its workers running, and interrupting the worker itself stops it

Wire, `packages/sigma/test/timeline.test.ts`:

- interrupt-withdraw: the interrupted row names the stop's requestId and the prompts it withdrew, so a client that lost the answer still gives them back
- claude-job-card, background-count: a background command's call reads working while it works and done after, the conversation lists it as a job meanwhile, and its report comes before Sigma's follow-up

Provider, `packages/sigma/test/openai.test.ts`:

- interrupt-wire: a ChatGPT answer streams live, and interrupting it closes the request and keeps what was said

Provider, `packages/sigma/test/claude.test.ts`:

- interrupt-idle, claude-job-report: stopping a Claude run leaves its background command working, and stopping the idle conversation stops the command through Claude Code

## Gotchas

- `conversation/interrupt` on an idle conversation stops its background work
  (`interrupt-idle`); with none, it stops nothing, though the timeline still
  gains `◆ ada interrupted`.
- Where the words stop depends on timing: the committed `pi.assistant` ends after
  some number of words, always before `ten`.
- With the default 30 ms echo, the run ends before you can interrupt it.
  Interrupt needs a script with `delayMs`.
