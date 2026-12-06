# Tools

Tools return separate channels for the model, programs and clients, are bounded and replay-safe, and can call each other under the same hooks.

## Sub-features

- `tool-output-channel` [kernel] Result channel `output` for the model, with text and images (R279): Model gets prepared content
- `tool-structured-output` [kernel] Result channel `structuredOutput` for programs (R279): Scripts and other tools get typed values, not parsed text
- `tool-details` [kernel] Result channel `details` for UIs (R279, §7.3): A client draws a diff or a table without the model paying for it
- `tool-diagnostics` [kernel] Diagnostics, delivered in a `<harness>` block (§7.3): Model learns output was cut or an image dropped, without polluting results
- `tool-usage` [kernel] Usage on a tool result (§7.3, §8.6): A tool that calls a model has its cost counted
- `tool-terminate` [kernel] `control.terminate` (§7.3): A tool ends the run with no further model call
- `tool-add-tools` [kernel] `control.addTools` (§7.3): A tool makes more tools available at the next step
- `tool-handoff` [kernel] `control.handoff` (§7.3): A tool resets context and carries a brief
- `tool-replay-policy` [kernel] Replay policy safe or unsafe (§7.3, §8.4): Read-only calls rerun after a crash; the rest are marked interrupted
- `tool-prepare-arguments` [kernel] `prepareArguments` (§7.3): Normalize odd model arguments before validation and hooks
- `tool-output-schema` [kernel] `structuredOutputSchema` validation (R279, §7.3): Programs can trust a declared shape
- `tool-callers` [kernel] `callers`: who may call a tool (R333-349): A tool can be reachable only from scripts or only from the model
- `tool-model-tools` [kernel] `modelTools`: offered versus callable (R333-349): Trim the prompt without removing a capability
- `tool-deferred-search` [kernel] Deferred tools and `tool_search` with BM25 (R333-349, `tool-search`): Hundreds of tools without a huge prompt; loaded tools stay offered after compaction
- `tool-parallel` [kernel] Parallel tool rounds (§8.5): Several read-only calls finish faster
- `tool-execution-mode` [kernel] `executionMode` per tool (§7.3): A tool forces its call to run alone
- `tool-output-limits` [kernel] Output limits per tool, default 50 KiB, 2000 lines, head or tail (§7.3): No tool can flood the context, and extension tools get it free
- `tool-sanitize` [kernel] Output sanitizing (§7.3): Control characters and bad bytes never reach the model or terminal
- `tool-truncated-file` [kernel] Truncated output saved to a file (§7.3): The model can still read what was cut
- `tool-output-throttle` [kernel] Adaptive throttle on running output (§7.3): A chatty command doesn't overload storage
- `tool-output-window` [kernel] `outputWindow`, `skipped` count (§7.3, §8.2): Live view shows head, tail and how much was skipped
- `tool-unavailable` [kernel] `tool_unavailable` when a call names a tool not offered (§7.3): A model can't call something withheld
- `tool-retained-output` [kernel] `retainedOutput` kept across a crash (§7.3): Output so far survives
- `tool-api-env` [kernel] `api.env` in the tool API (§7.3): Tools work on whichever environment the conversation uses
- `tool-api-commit` [kernel] `api.commit` and `api.memo` in tools (§7.3): A tool stores progress atomically and doesn't repeat steps after a crash
- `tool-api-create` [kernel] `api.createTask`, `api.conversation` (§7.3, R772-797): A tool starts durable work or a conversation
- `tool-execute-tool` [kernel] `executeTool`: tools calling tools (R307-331): Compose tools with the same hooks and approvals
- `tool-nested-live` [kernel] Live view of nested calls, `nestedTools` (§7.3, §8.2): People see what a script or tool is doing inside
- `tool-nested-key` [kernel] Nested call key and reattach, `NestedCallDoc` (§7.3): A restarted tool finds its running nested call and does not start a new one
- `tool-abandon-on-restart` [kernel] `abandonOnRestart` (R351-353, §5.4): A long-lived server-type tool is dropped on restart, not rerun
- `tool-file-queue` [kernel] Per-file mutation queue (§7.3, `file-mutation-queue`): Two parallel edits to a file don't overwrite each other
- `tool-edit` [kernel] Edit details: fuzzy matching, line endings, a diff (`edit-diff`): Fewer failed edits and a diff to show
- `tool-read` [kernel] `read` with text and images (R245-305): Reads handle pictures
- `tool-write` [kernel] `write` (R245-305): Create or replace a file
- `tool-bash` [kernel] `bash` with streaming and timeouts (R245-305): Run commands
- `bash-default-timeout` ends a `bash` command that runs past 30 minutes, or past its `timeout` argument in seconds, with an error naming the limit and the argument: a command that never ends does not hold a run for ever
- `job-command` starts a `bash` command in the background with `background: true` (and a `powershell` one, where a host offers that tool): the call answers at once with the job's number and the file its whole output goes to, the conversation lists the job while it works, and the job's end comes back as a report from the job, which starts a run when the conversation is idle. It ends done, failed (its exit, or its time limit: the call's `timeout`, or 30 minutes), stopped by `stop_job`, by a person's `job/stop` or by interrupting the idle conversation, whose report starts no run and names the person who stopped it, or cut off by a server restart, told once. In a Claude or agy conversation the report is sent to the harness as its next prompt.
- `job-move` moves a call that holds a run to the background while it runs, when a person asks with `conversation/background`: a `bash` (or `powershell`) command goes on unbroken as a job, its call gets its result at once, with what the command wrote so far, who moved it, the job's number and the file its whole output goes to, and the run goes on. The job is listed before the call has its result, and from there it is a `job-command` job: its end comes back as a report, and `job/stop`, `stop_job` and an interrupt of the idle conversation stop it. The method answers the calls it moved, each with its job, and each call that stayed, with why: a call that waits for a person has not started; a code mode script, or a call of a tool with no work to move, runs nothing that can be moved; and a call agy runs itself stays because agy cannot move a running call. A call Claude Code runs itself, a command or a subagent, is moved by Claude Code: the call gets Claude Code's own result, which names the task and not the person, and its work is a job of the conversation from then on, as work Claude started in the background is (`claude-command-job`, `claude-job-report` in [Claude](./claude.md)). Claude Code moves a call only once it has announced it as a task, about 3 s into a command: asked before that, the method answers the call as held, saying Claude Code moves it if it starts it as a task, and a command or a subagent then moves; a call Claude Code runs as no task, such as a read, stays. A call of sigma's own tools moves in any conversation, a Claude Code one with remote hands included. An idle conversation answers with nothing moved.
- `tool-bash-prefix` [kernel] `commandPrefix` and `prepare` on `bash` (`tools/bash.ts`): Set up shells or wrap commands per deployment
- `tool-argument-validation` [kernel] Argument coercion and validation (R245-305): A bad call returns a readable error
- `tool-crash-result` [kernel] A tool crash becomes an error result (§7.3): One broken tool doesn't kill the run
- `tool-search-ranking` [kernel] BM25 ranking and tokenizing order what `tool_search` finds.
- `tool-image-preparation` [kernel] Reading images resizes them, honours EXIF orientation and re-reads a file that changed.
- `tool-args-typebox` [kernel] Tool arguments declared with a TypeBox schema are validated the same way as JSON Schema.
- `tool-powershell` [kernel] `powershell` runs on Windows hosts.
- `tool-streamed-output` [kernel] `api.output()` streams from a custom tool and becomes the result when `execute()` returns no output.
- `tool-grep` [kernel] `grep` searches file contents with a regular expression through the conversation's environment, skipping binary and git-ignored files.
- `tool-glob` [kernel] `glob` lists files matching a glob, newest first, through the conversation's environment.
- `tool-apply-patch` [kernel] `apply_patch` adds, updates, moves and deletes files from one patch in the Codex format, under the per-file mutation queue.

## How to get to it

### People

- Run `sigma exec --auto '<prompt>'`: a `bash` call that runs past its limit ends with the error. The model reads it and may retry with a larger `timeout`.

### Agents

- A model's `bash` call with `background: true` starts a job, and its `stop_job` call with the job's number stops it (`job-command`); a client stops it with `job/stop` and that number. A client reads the job in the timeline's `state.jobs`, the call's `background`, and the report's `inbound` row with `source: "job"`; `conversation/interrupt` on the idle conversation stops it.
- Call `conversation/background` with the conversation's id and `author`, and `call` to move one call only, by the id its call row has (`job-move`). It answers `{"moved": [{"call", "job"}], "held": [{"call", "reason"}]}`.
- Any conversation's `bash` call, from `sigma exec`, `conversation/submit` or a script's `tools.bash`. The `tool-*` kernel use cases have no client path of their own and no `drive.ts` steps.

## Driving it with drive.ts

Preconditions: `drive.ts r up --script <file>` whose first step is
`{"tool": {"name": "bash", "input": {"command": "sleep 5", "timeout": 1}}}`,
then `{"text": "done"}`.

- **Explicit timeout** (`bash-default-timeout`). Run
  `drive.ts r sigma exec --auto 'go'`: stdout `done` after about a second.
  Take the id from `drive.ts r rpc conversation/list`, then
  `drive.ts r watch <id> --save timeout`: the `tool_result` for `bash` has
  `"isError": true` and the text `Command timed out after 1 seconds`. The
  `bash` tool's `description` in `system` ends `(default 1800)`. The
  30-minute default has no recipe: it is the same path with no `timeout`
  argument, and a wire test shortens it (see Tests).

- **Background command** (`job-command`). A run whose script is
  `[{"tool": {"name": "bash", "input": {"command": "echo started; while [ ! -e /tmp/sigma-verify/r/go ]; do sleep 0.1; done; echo finished", "background": true}}}, {"text": "started it"}, {"text": "it finished"}, {"tool": {"name": "bash", "input": {"command": "sleep 600", "background": true}}}, {"text": "started a long one"}, {"tool": {"name": "stop_job", "input": {"job": "2"}}}, {"text": "stopped it"}]`.
  Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "talk", "cwd": "/tmp", "approvals": "auto", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say talk 'run it in the background'` and
  `drive.ts r timeline talk --until idle --shows 'started it' --save started.timeline.txt`:
  `▸ bash(echo started; …) · done · in background working` over
  `Started in the background as job 1. Its output is written to <file>.`, then
  `── idle` with `job command: echo started; …` under it.
  `touch /tmp/sigma-verify/r/go` and
  `drive.ts r timeline talk --until idle --shows 'it finished' --save finished.timeline.txt`:
  the call reads `in background done`, a `(job, done)` row says
  `The background command "…" completed.` over `started` and `finished`
  and the full output's file, then `sigma: it finished` with no job under
  `── idle`: the report started that run. `cat <file>` holds both lines.
  `drive.ts r say talk 'start a long one'`, wait for `started a long one`,
  then `drive.ts r say talk 'stop it'` and
  `drive.ts r timeline talk --until idle --shows 'stopped it' --save stopped.timeline.txt`:
  `▸ bash(sleep 600) · done · in background stopped`, `▸ stop_job · done`
  over `Stopped job 2.`, and a `(job, stopped)` row. No `sleep 600` process
  is left.
- **Move a running command** (`job-move`). A run whose script is
  `[{"tool": {"name": "bash", "input": {"command": "echo started; while [ ! -e /tmp/sigma-verify/r/go ]; do sleep 0.1; done; echo finished"}}}, {"text": "moving on"}, {"text": "it finished"}]`.
  `serve`, `client`, start conversation `talk` as above, `drive.ts r say talk 'run it'` and
  `drive.ts r timeline talk --until working --shows started`: `▸ bash(echo started; …) · running`
  over `started`. Then
  `drive.ts r rpc conversation/background '{"conversation": "talk", "author": {"id": "ada", "name": "ada"}}'`
  answers `"moved": [{"call": "call_…", "job": "1"}]` and `"held": []`, and
  `drive.ts r timeline talk --until idle --shows 'moving on' --unfolded --save moved.timeline.txt`:
  `▸ bash(echo started; …) · done · in background working` over `started` and
  `Moved to the background by ada as job 1; the command is still running. Its whole output is written to <file>. …`,
  then `sigma: moving on` and `── idle` with `job command: echo started; …` under it.
  `drive.ts r watch talk --save moved` holds the job in `docs.jobs` and the call's `tool_result`.
  `touch /tmp/sigma-verify/r/go` and
  `drive.ts r timeline talk --until idle --shows 'it finished' --unfolded --save finished.timeline.txt`:
  the call reads `in background done`, a `(job, done)` row says
  `The background command "…" completed.` over `started` and `finished`, then
  `sigma: it finished`. `cat <file>` holds both lines. The same call on the idle
  conversation answers `"moved": []` and `"held": []`.
- **Move, then interrupt** (`job-move`). In a fresh run whose script is
  `[{"tool": {"name": "bash", "input": {"command": "while [ ! -e /tmp/sigma-verify/r/go ]; do sleep 0.1; done; echo finished"}}}, {"text": "one two three", "hold": "/tmp/sigma-verify/r/hold"}, {"text": "it finished"}]`,
  start `talk`, `say talk 'run it'`, `timeline talk --until working --shows '· running'`,
  take the call's id from `timeline talk --json` and move it with
  `rpc conversation/background '{"conversation": "talk", "call": "<id>", "author": {…}}'`.
  `timeline talk --until working --shows 'sigma: one'` shows the run going on, then
  `drive.ts r interrupt talk` and `timeline talk --until idle --unfolded --save interrupted.timeline.txt`:
  `✗ interrupted: aborted`, and under `── idle` the `job command: …` still listed. The
  file the result names exists and is empty. `touch /tmp/sigma-verify/r/go`, then
  `timeline talk --until idle --shows 'it finished'`: the report's row and the run it started.
- **Background command, server killed** (`job-command`). In a fresh run whose
  script is `[{"tool": {"name": "bash", "input": {"command": "echo begun; sleep 600", "background": true}}}, {"text": "started it"}]`,
  `serve`, start conversation `cut` as above, `say cut 'run it in the background'`,
  `timeline cut --until idle --shows 'started it'`, then `drive.ts r kill-server`
  and `drive.ts r serve`. `drive.ts r timeline cut --until idle --shows 'cut off' --save after-restart.timeline.txt`:
  the call reads `in background cut off`, and one `(job, cut off)` row says
  `… was cut off: the server restarted before it ended.` with the full
  output's file. The report starts a run; the script having started over, that
  run starts a second job.

## Sources

Feature ledger area L: spec §5.4, §7.3, §8.2, §8.4, §8.5; README Tools, Calling tools from tools, Who may call a tool, Tasks a restart abandons; examples 16-coding-tools, 25-coding-agent, 29-tool-override.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- bash-default-timeout: a bash command past the default ends with an error naming the limit and the timeout argument

Wire, `packages/sigma/test/wire.test.ts`, for the server's idle exit:

- server-idle-exit, job-command: a command sigma started in the background keeps the server up after its client leaves, past the idle grace, until it ends

Wire, `packages/sigma/test/timeline.test.ts`:

- job-command, background-count: a command started in the background answers at once and is listed as a job while it works, and its report starts a run once it ends
- job-command, job-stop: job/stop stops one command sigma started in the background, naming who stopped it, with no run, while the other works on
- job-command, interrupt-idle: stop_job stops a command started in the background, as interrupting the idle conversation does; its report joins the conversation and starts no run
- job-command: a command started in the background is stopped at its time limit, and its report names the limit and the timeout argument
- job-move, background-count: a person moves the command that holds a run to the background: it is listed as a job before its call gets a result naming them, the run answers while it works on, and its report starts a run once it ends
- job-move, interrupt-wire: interrupting the run after a move stops the run and leaves the moved command working, and its end starts a run
- job-move, approval-ask: a move leaves a call that waits for a person, saying it has not started, and once allowed it runs as its call
- job-move, job-stop: job/stop stops a command a person moved, naming who stopped it, and its call reads stopped
- job-move: a move moves nothing in an idle conversation, says a call it names holds no run, and leaves a code mode script holding the run, saying why

Provider, `packages/sigma/test/claude.test.ts`:

- job-move, claude-approval: a move leaves a Claude Code call that waits for a person, saying it has not started, and once allowed the call runs in the foreground to its result and is no job
- job-move, claude-command-job, claude-wake: a person moves a Claude Code command to the background before Claude Code has announced it as a task: Claude Code moves it once it has, the command is a job before its call reads moved, the run answers, and the command's end starts a run with its report
- job-move, claude-stop: interrupting a Claude Code run after a move stops the run and leaves the moved command working, and its end starts a run with its report
- job-move, claude-job-report, subagent-claude: a person moves a Claude Code subagent that holds the run to the background: the move answers with its job, the subagent's call gets its result and the parent goes on, and the subagent's end is reported in the parent

Provider, `packages/sigma/test/agy.test.ts`:

- job-move, gemini-approval: moving the call that holds an agy conversation's run moves nothing and says agy cannot move a running call, and the call goes on to its result

Live, `packages/sigma/test/live.test.ts`, the real Claude Code on a tape:

- job-move, claude-command-job, claude-wake: the real Claude Code moves a running command to the background when a person asks, so the command is a job, its call reads Claude Code's word of the move, the run answers, and the command's end starts a run with its report
- job-move, claude-job-report, subagent-claude: the real Claude Code moves a subagent that holds the run to the background when a person asks, so the subagent is a job, the parent goes on, and the subagent's end is reported in the parent

Stack, `packages/sigma/test/stack.test.ts`:

- job-command: a command started in the background that a server kill cut off reads cut off after the restart, told once, in a run its report starts

Package, `packages/hosted/test/outside-a-run.test.ts`:

- hosted-outside-a-run, job-command: the report of a job sigma ran, such as its own bash command started in the background, is sent to the harness

`bun run coverage` lists every id here with its test, its mapped upstream rows or its owning child.

## Gotchas

- A job's number counts within its conversation; `stop_job` takes that number, not a task id.
- A background command keeps an idle server up until it ends; `server/stop` and a kill cut it off.
- A scripted run starts its steps over after a restart, so the run a cut-off report starts plays step 1 again.
- A move reaches a command only once it runs: a call that waits for a person's approval stays, as `it has not started`, in a Claude Code conversation too.
- In a Claude Code conversation a move can answer `held` and still happen: Claude Code moves a command only once it has announced it as a task, so a move asked in the command's first seconds is made then, in the same turn. The `jobs` document and the call's result say when (**Move a running command** in [Claude](./claude.md)).
- A second move of a call that already moved answers `call <id> holds no run` when it names the call, and nothing held when it does not. In the moment before the call has its result, it answers `the bash call runs nothing that can be moved to the background`.
- A move asks the environment for the command's output file. When the environment cannot make it (its temporary folder is full or cannot be written), the command fails as one whose output could not be kept does, and nothing moves.
- No test moves a call of sigma's own tools in a Claude Code conversation with remote hands: the fake Claude Code's recordings hold no command that runs long enough to move.
- A moved command keeps the time limit its call had, counted from its start (the call's `timeout`, or 30 minutes), and a server restart cuts it off like any `job-command` job.
- A command a code mode script runs is the script's: `conversation/background` leaves the script holding the run.
- The file a moved call names is the command's whole output from its first byte, made at the move when the output had not passed 50 KB or 2000 lines yet.
- `stop_job` on a job that already ended fails with `job <n> already ended: <state>`.
