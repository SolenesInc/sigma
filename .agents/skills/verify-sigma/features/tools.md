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

Stack, `packages/sigma/test/stack.test.ts`:

- job-command: a command started in the background that a server kill cut off reads cut off after the restart, told once, in a run its report starts

Package, `packages/hosted/test/outside-a-run.test.ts`:

- hosted-outside-a-run, job-command: the report of a job sigma ran, such as its own bash command started in the background, is sent to the harness

`bun run coverage` lists every id here with its test, its mapped upstream rows or its owning child.

## Gotchas

- A job's number counts within its conversation; `stop_job` takes that number, not a task id.
- A background command keeps an idle server up until it ends; `server/stop` and a kill cut it off.
- A scripted run starts its steps over after a restart, so the run a cut-off report starts plays step 1 again.
- `stop_job` on a job that already ended fails with `job <n> already ended: <state>`.
