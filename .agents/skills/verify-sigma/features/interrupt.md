# Interrupt

A client stops Sigma mid-answer. The words said so far stay in the transcript,
the run ends interrupted, and the conversation goes idle, ready for the next
prompt. Any client can interrupt any conversation's run, and stop one of its
background jobs where whoever runs the job can stop it alone.

## Sub-features

- `interrupt-wire` stops it with `conversation/interrupt` from another client.
- `interrupt-idle` stops the background jobs still going on under an idle
  conversation: `conversation/interrupt` with no run stops every
  background job on that conversation, both the commands sigma started in the
  background (`job-command` in [Tools](./tools.md)) and hosted ones (Claude
  Code's background subagents and commands), and never crosses a worker boundary. Workers are
  independent trees, stopped by `stop_worker`, by `job/stop` on the worker's
  job, or by interrupting the worker's own conversation. Stopping a run leaves its hosted background jobs and
  workers going. Each stopped job's report, naming who interrupted, joins the
  transcript at once and starts no run.
- `job-stop` stops one background job with `job/stop`, in a working or an
  idle conversation, and leaves the others working: a command sigma started in
  the background (`job-command` in [Tools](./tools.md)), or a hosted one. The job's record says
  `stopped` and its report, `The background <kind> "<title>" was stopped by
<name>.`, joins the transcript without starting a run: an idle conversation
  records it at once, and a working run places it at its next step or its
  end. A job the conversation does not have, one that already ended, and one
  whose harness stops jobs only all at once (agy) are refused, saying which.
  A worker with an assignment in flight is listed as a job too, and
  `job/stop` stops it as `stop_worker` does, with no record and no report
  (`worker-job` in [Workers](./workers.md)).
- `background-count` lists each background job working under the
  conversation in the timeline's state, as `job <kind>: <title>` under the
  status line, beside its runs and while it is idle, until the job ends or is
  stopped. Its workers with an assignment in flight follow its jobs, as
  `job agent: <name>`.
- `interrupt-withdraw` withdraws the prompts waiting in the inbox: each leaves
  the inbox without running, and the transcript gets a `withdrawn` entry
  naming its `requestId`, so a client that lost its watch learns the prompt's
  fate from entries alone. A prompt sent after the interrupt, while the run
  still stops, waits and runs once it stopped. `conversation/interrupt`
  answers `{"withdrawn": [...]}`: each person's prompt it withdrew from this
  conversation's inbox, oldest first, as `{submission, requestId, author, text}`,
  taken in the commit that withdrew them, so a steer a run took in at a boundary
  is never listed. The `interrupted` entry of that commit holds the same
  list as `withdrawn`, with the `requestId` the client gave the interrupt, and
  the interrupted notice row carries both. A client whose answer was lost finds
  its stop's row by that `requestId` and gives the prompts back from it.

## How to get to it

### People

None.

### Agents

- Call `conversation/interrupt` with the conversation's id and `author`; it
  answers the prompts it withdrew (`interrupt-withdraw`).
- Call `job/stop` with the conversation's id, a job's `id` from the
  timeline state's `jobs`, and `author`; it answers `null`, or refuses with
  `NoSuchJob`, `JobEnded` or `CannotStopOneJob` (`job-stop`).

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
  `assistant` entry whose text ends before `ten`, with
  `"stopReason": "aborted"`, then a `run_end` entry with
  `"outcome": "interrupted"`.
- **Wire.** In a fresh run with the same script, run `drive.ts r serve`, start
  a conversation with `rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`, and run
  `drive.ts r watch <id> --submit count --until run_end --save wire &` in the
  background. Once its output holds a live word such as `"two "`, run
  `drive.ts r rpc conversation/interrupt '{"author": {"id": "ada", "name": "ada"}, "conversation": "<id>"}'`. The
  watch ends on an `assistant` entry with what was said and
  `"stopReason": "aborted"`, then `run_end` with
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
  `drive.ts r timeline jobs --shows 'was stopped by ada' --save stopped.timeline.txt`:
  a second `◆ ada interrupted`, the report
  `Sleep 600 seconds in background (job, stopped): The background command "Sleep 600 seconds in background" was stopped by ada.`,
  no job under `── idle`, and no run started; `--unfolded` shows the call as
  `▸ Bash(sleep 600) · done · in background stopped`. A background call that
  a work row folds unfolds without its job (G5).
- **Stop one job** (`job-stop`, `--fake-claude job_stop`). Run
  `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "jobs", "provider": "claude", "approvals": "auto", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say jobs 'Use the Bash tool twice, both with run_in_background set to true, to run sleep 600 and sleep 601. Do not wait for them. Reply with exactly: started'`
  and
  `drive.ts r timeline jobs --until idle --shows 'Second sleep' --save two-jobs.timeline.txt`:
  `sigma: started`, then `── idle` over `job command: First sleep` and
  `job command: Second sleep`. `drive.ts r timeline jobs --json` lists them
  in `state.jobs` as `b00000001` and `b00000002`, each `"by": "Claude Code"`.
  `drive.ts r rpc job/stop '{"conversation": "jobs", "job": "nope", "author": {"id": "ada", "name": "ada"}}'`
  is refused `NoSuchJob`: `conversation jobs has no job nope`. The same
  with `"job": "b00000001"` answers `null`, and
  `drive.ts r timeline jobs --shows 'was stopped by ada' --save stopped-idle.timeline.txt`
  shows `First sleep (job, stopped): The background command "First sleep" was stopped by ada.`
  after `sigma: started`, no new run, and `── idle` over
  `job command: Second sleep` alone; `--unfolded` shows
  `▸ Bash(sleep 600) · done · in background stopped` and
  `▸ Bash(sleep 601) · done · in background working`. Stopping `b00000001`
  again is refused `JobEnded`: `job b00000001 already ended: stopped`.
  Then `drive.ts r say jobs 'Reply with exactly: done'` and
  `drive.ts r timeline jobs --until working --save working.timeline.txt`
  (the fake holds the run until the stop it recorded), `job/stop` with
  `"job": "b00000002"`, and
  `drive.ts r timeline jobs --until idle --shows 'Second sleep (job, stopped)' --save stopped-working.timeline.txt`:
  `sigma: done`, then `Second sleep (job, stopped): The background command "Second sleep" was stopped by ada.`
  and `── idle` with no job. `drive.ts r watch jobs --save entries` shows two
  `run_end` entries and two `job_report` entries whose data holds
  `"status": "stopped"` and `"stoppedBy": {"id": "ada", "name": "ada"}`; the
  fake's log holds one `stop_task` for each.
- **Withdraw.** In a fresh run with the same script, run `drive.ts r serve`,
  start a conversation, and run
  `drive.ts r watch <id> --submit count --until run_end --save withdraw &`.
  Once its output holds a live word, run
  `drive.ts r rpc conversation/submit '{"conversation": "<id>", "requestId": "waiting-1", "author": {"id": "ada", "name": "ada"}, "text": "then this"}'`,
  then `conversation/interrupt` with `"requestId": "stop-1"`. The watch shows
  `inbox` holding the prompt, then one change that empties it and adds
  `withdrawn` with `{"requestId": "waiting-1"}` and `interrupted`
  with `"requestId": "stop-1"` and the same `withdrawn` list as the reply,
  before `run_end` `interrupted`. The `conversation/interrupt` reply
  lists
  `{"submission": <id>, "requestId": "waiting-1", "author": {"id": "ada", "name": "ada"}, "text": "then this"}`.
  `drive.ts r rpc timeline/rows '{"conversation": "<id>"}'` answers the
  interrupted notice row with `"requestId": "stop-1"` and that list.

## Contexts

- **Second client.** Any client can interrupt, and every client sees the run end `interrupted`.
- **Claude.** Stopping a Claude run interrupts Claude Code's turn and keeps its process for the next prompt, in [Claude](./claude.md) `claude-stop`.
- **Workers.** Stopping a parent, running or idle, leaves its workers working, though its timeline lists each with an assignment in flight as a job; `stop_worker`, `job/stop` on that job (`worker-job`) or interrupting the worker's own conversation stops it (`worker-interrupt`).
- **Claude jobs.** Stopping a Claude run leaves the background commands Claude Code started working, and `conversation/interrupt` on the idle conversation stops them through Claude Code's `stopTask`; Claude Code stops its background subagents with the run. `job/stop` stops one through `stopTask`, working or idle, and Claude Code's own word of that stop is not reported again. See [Claude](./claude.md) `claude-job-cut-off`.
- **Gemini jobs.** `agy` stops a background command only by cancelling its session, which ends every job and any open turn, so `job/stop` on an agy job is refused `CannotStopOneJob`; `conversation/interrupt` on the idle conversation stops them all. See [Gemini](./gemini.md).

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- interrupt-wire: interrupting keeps what sigma already said and marks the run interrupted
- interrupt-withdraw: interrupting withdraws the prompts that wait, and the transcript names each by its requestId
- interrupt-withdraw: the interrupt answers which prompts it withdrew, each with its id, requestId, author and text, oldest first
- worker-interrupt, interrupt-idle: interrupting a conversation, running or idle, leaves its workers running, and interrupting the worker itself stops it

Wire, `packages/sigma/test/timeline.test.ts`:

- interrupt-withdraw: the interrupted row names the stop's requestId and the prompts it withdrew, so a client that lost the answer still gives them back
- job-stop, background-count: stopping one of two Claude background commands while the conversation is idle stops it through Claude Code, and the timeline shows it stopped with its report and no run, while the other keeps working; the second, stopped while a run works, reports in that run
- job-stop, claude-job-report: stopping one background Claude subagent with job/stop and another by interrupting its own conversation stops each through Claude Code, and the parent shows each stopped once, naming who stopped it
- claude-job-card, background-count: a background command's call reads working while it works and done after, the conversation lists it as a job meanwhile, and its report comes before Sigma's follow-up
- job-command, job-stop: job/stop stops one command sigma started in the background, naming who stopped it, with no run, while the other works on
- worker-job, job-stop, background-count: a worker with an assignment in flight is listed as a job of its parent, job/stop stops one as stop_worker does, naming who interrupted it and the prompt it withdrew in the worker's own conversation and telling its parent nothing, while the other works on and is listed no more once it answered
- job-command, background-count: a command started in the background answers at once and is listed as a job while it works, and its report starts a run once it ends
- job-command, interrupt-idle: stop_job stops a command started in the background, as interrupting the idle conversation does; its report joins the conversation and starts no run
- job-move, background-count: a person moves the command that holds a run to the background: it is listed as a job before its call gets a result naming them, the run answers while it works on, and its report starts a run once it ends
- job-move, interrupt-wire: interrupting the run after a move stops the run and leaves the moved command working, and its end starts a run

Provider, `packages/sigma/test/openai.test.ts`:

- interrupt-wire: a ChatGPT answer streams live, and interrupting it closes the request and keeps what was said

Provider, `packages/sigma/test/claude.test.ts`:

- interrupt-idle, claude-job-report: stopping a Claude run leaves its background command working, and stopping the idle conversation stops the command through Claude Code

Provider, `packages/sigma/test/agy.test.ts`:

- job-stop, gemini-job: stopping a working agy job is refused, saying agy stops a conversation's jobs only all at once, and agy is sent no cancel, so the job works on

## Gotchas

- A call a person moved to the background (`job-move` in [Tools](./tools.md))
  is a job from then on: interrupting the run leaves it working. That holds
  for a command Claude Code moved too, whether a person asked or Claude Code
  moved it at its timeout (**Move, then interrupt** in
  [Claude](./claude.md)); interrupting the idle conversation then stops it
  (`interrupt-idle`). A subagent Claude Code moved is a background subagent,
  and no test interrupts the run of one.
- `conversation/interrupt` on an idle conversation stops its background work
  (`interrupt-idle`); with none, it stops nothing, though the timeline still
  gains `◆ ada interrupted`.
- A background subagent is stopped either way: `job/stop` on its parent, or
  `conversation/interrupt` on the subagent's own conversation (`conversation`
  in the parent's `state.jobs`). Both name the person in the parent's report.
  Claude Code 2.1.312 keeps the parent's run working while a background
  subagent works, so a subagent is stopped during that run, and its report
  joins at the run's next step or its end (`--fake-claude job_stop_agent`).
- A job's id is the harness's (`b00000001` in the fixture), not a number
  Sigma gave it: read it from the timeline state's `jobs`.
- A report of a job stopped while a hosted run works joins at that run's next
  step; a turn with no tool call has none, so it lands after the answer, before
  the conversation goes idle.
- Where the words stop depends on timing: the committed `assistant` ends after
  some number of words, always before `ten`.
- With the default 30 ms echo, the run ends before you can interrupt it.
  Interrupt needs a script with `delayMs`.
