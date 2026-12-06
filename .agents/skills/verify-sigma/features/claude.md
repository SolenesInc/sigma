# Claude

A conversation started with `--provider claude` is answered by Claude Code
through the Claude Agent SDK, with Claude Code's own tools and session. Sigma
shows Claude's calls as calls of its own, asks a person before the calls Claude Code
would ask about, keeps a conversation's Claude Code process for its next run
for 30 minutes, keeps it through a stop, resumes Claude Code's session where sigma's transcript ends
when it starts a new process, and after a crash tells Claude which calls were
cut off. When Claude Code has
lost the session, or a conversation is switched to Claude from another
provider, sigma retells the conversation to a new Claude Code session. Claude
Code gets the conversation's model and effort, and a switch between Claude's
models or efforts goes on in the same process and session. Sigma asks Claude
Code how it is signed in and which models it offers without asking Claude
anything. A Claude Code that
cannot sign in ends the run failed with Claude Code's own message. When
Claude Code compacts its own context, sigma keeps Claude's summary as a
compaction; `/clear` starts a new context in sigma's transcript too. A
conversation past 200,000 tokens that sits idle compacts two minutes before
its prompt cache would expire, so the person who comes back does not pay to
read the whole context again. Work Claude Code runs in the background, a
subagent or a command, outlives the run that started it: its end shows in
the parent as a report, and when the conversation is idle the report wakes
it into a run that serves Claude Code's own follow-up.

## Sub-features

- `claude-answer` streams Claude's answer and commits it as an `assistant` entry.
  While it is written, each commit adds its new text to
  `docs.live.generation.message` as an `"a"` op, as sigma's own loop does,
  never the whole message again.
- `claude-approval` turns a Claude Code permission prompt into an approval,
  `approval <id>: allow <call>?` in the timeline's state; `approval/resolve`
  allowing it lets the call run, and refusing it refuses the call.
- `claude-read` shows a call Claude Code allows on its own, such as a `Read`,
  with its result and no approval.
- `claude-exec-deny` makes `exec` refuse Claude's calls that would ask, unless
  `--auto`.
- `claude-auto` lets every call run in a conversation started with `--auto`.
- `claude-live` keeps a conversation's Claude Code process after its run and
  hands it the next run, told only what came after what it has seen. An edit,
  a reset, another provider's answer, a change of tools, or clearing the model
  or effort between runs closes it, and the next run starts a process at the
  position. So does a run that fails. A run ends when Claude Code goes idle,
  so a turn Claude Code runs on its own before then, for a job that ended,
  is that run's answer, and never the next prompt's.
- `claude-stop` interrupts Claude Code's turn when a run is stopped, records
  the cut-off calls as interrupted, and keeps the process live once Claude
  Code ended the turn. The next prompt goes to that process, told nothing
  about the cut-off calls, since its session holds the stop. A process that
  does not end its turn within 5 seconds is closed, and the next run resumes,
  told which calls were cut off. What Claude Code says as it stops, such as
  that it goes on from an approval, starts no run: the conversation stays
  stopped until the next prompt.
- `claude-idle-release` closes a live process after 30 minutes without a run;
  the next run starts one that resumes the session. A process that waits to
  compact (`claude-idle-compaction`) stays past the 30 minutes, and one with a
  job working stays until 30 minutes after its last job ended.
- `claude-job-report` shows a job's end in its parent as a `job_report`
  entry, whose text is what the parent is told: `The background agent "<title>" completed: <its answer>`,
  or a command's summary as Claude Code words it. The run that reads Claude
  Code's notification commits it; one read while no run serves waits for the
  wake. A live Claude Code is never sent a report, since it read the
  notification itself; a new process is told it, as anything else its
  session missed. The `jobs` document holds each job by Claude Code's
  task id, with who runs it (`by`, `Claude Code`, which the report's data names too), its `kind`, `title`, `state` (`working`, `done`, `failed`,
  `stopped`, `cut off`) and summary.
- `claude-wake` starts a run when Claude Code begins a turn on its own while
  the conversation is idle, as after a background job's end. The reports read
  before it are the run's input, by no person, and the run sends Claude Code
  nothing: it serves the turn Claude Code began. A busy conversation places
  them at its next step instead.
- `claude-command-job` makes each background command Claude starts a job of
  the conversation, as each background subagent is, so its end is reported.
  A command or a subagent that starts in the foreground becomes one when
  Claude Code moves it to the background: when a person asks with
  `conversation/background` (`job-move` in [Tools](./tools.md)), or by
  itself when a command reaches its `timeout`. The job is listed before the
  call has its result, which is Claude Code's own word of the move.
- `claude-subagent-command` leaves a background command a Claude subagent
  starts out of both conversations' jobs. Claude Code stops it when a
  foreground subagent ends, so nothing outlives the subagent's agent call. A
  background subagent's command outlives the subagent; when it ends, Claude
  Code wakes the subagent, whose second end the parent reports as
  `The background agent "<title>" completed: <summary>` in a run nobody
  prompted.
- `claude-job-cut-off` ends a job `cut off` when its process ends first: a
  server stop, a crash, or a run that needs a new process. The parent gets
  one report, `The background <agent|command> "<title>" was cut off: Claude Code ended before it did.`,
  and the next run tells Claude Code. Stopping a run leaves its background
  commands working, and `conversation/interrupt` on the idle conversation stops them
  (`interrupt-idle` in [Interrupt](./interrupt.md)); Claude Code stops its
  background subagents with the run itself, so they end `stopped`. `job/stop`
  stops one job through `stopTask` (`job-stop`). A job a person stopped is
  reported by the stop, at once and without a run; Claude Code's own word of it
  is not reported again. Any other report Claude Code gives while no run serves
  waits for the next run, or joins the transcript when its process closes first.
- `hosted-outside-a-run` [kernel] holds the rule above for every harness,
  not only Claude Code: the hosted process, not the adapter, decides that a
  run ends at the harness's turn-over, that a job's end is committed by the
  run serving or held for the wake, and that a turn the harness begins by
  itself while no run serves wakes the conversation, with a report that the
  harness `continued on its own` when no job's end came before it, and that
  background work the harness starts or moves as a run is stopped is
  recorded by the next run. Proven
  over a scripted connection with no harness, since no second adapter has a
  client path yet; Claude Code's client path is `claude-wake` and
  `claude-job-report`.
- `claude-job-card` lets a client read each background job where Claude
  started it: the timeline's state lists it as `job <kind>: <title>` while it
  works, a command's call reads `in background <state>`, `working` then
  `done`, `failed`, `stopped` or `cut off`, and a subagent's agent call reads
  `stopped` or `cut off` when its job ended so. Each report is a row under the
  job's title, `<title> (job, <status>): <report>`, as a subagent's mail is,
  before Sigma's reply to it; a report with no job, which says Claude Code
  continued on its own, reads under `background`.
- `claude-idle-compaction` compacts an idle conversation whose last request
  had a context of 200,000 tokens or more: two minutes before the prompt
  cache that request read or wrote expires, sigma compacts it as
  `conversation/compact` does, sending `/compact` as the conversation's input,
  by `sigma`, to the live process. The run commits
  Claude's summary as a compaction, then the process closes. A run that
  starts first moves the compaction to its own cache's expiry; a conversation
  that is busy then is not compacted. `claude_idle_compaction = false` in
  `config.toml` turns it off. Claude Code's own idle compaction is always off
  in sigma's sessions (`"idleCompaction": false`). What the cache saves is in
  [Prompt cache](./prompt-cache.md).
- `claude-resume` continues Claude Code's session in each run that starts a
  process: after an idle release, after the process exited, and after the
  server restarted or was killed. A fork's first run forks its parent's
  session at the fork's entry, so the fork's model holds what the parent held
  there and nothing after it.
- `claude-session-gone` retells the conversation to a new Claude Code session
  when Claude Code no longer has the old one, and the run answers as usual.
  The retelling is the new session's first message, one text:
  `This session joins a conversation that is already in progress and does not hold its history. Here is the record of it so far.`,
  then the whole context, never cut, as a `<conversation_record>` of
  numbered entries: a person's message with their name
  (`<message n="1" from="user" name="ada">`), the model's as
  `from="assistant"`, a call with its id and tool (`<tool_call>`), a result
  with its call and a status, `ok`, `error` or `interrupted`
  (`<tool_result>`), and as an `<event>` who interrupted a run, a
  compaction's summary, a reset's handoff or a change behind the target. Then
  six rules under `How to read the record:`, the last saying it is a new
  session whose background jobs and shells are gone, then
  `Continue the conversation: respond to the new message below.` and each
  message being answered as `<new_message from="user" name="...">`. A
  context of prompts alone, as a conversation's first run has, is sent as it
  is. Text the record tells cannot open or close one of its elements: a `<`
  that would, in any case or spacing, as in a tool result holding
  `</tool_result>`, is written `&lt;`, and every other character stays as
  written. A name in an attribute has `<`, `>`, `&` and `"` escaped and
  stays on one line. The wording was
  measured on Claude Code (seed s-t0gqr5, RESULTS.md): change it only with a
  new measurement.
- `claude-cut-off` records a call the server's crash cut off as interrupted,
  and Claude answers knowing it was. A resumed or live session that missed
  anything besides new prompts is told it as a record too, opening
  `Here is the record of what happened in this conversation since this session last saw it.`,
  with the first five rules, and ending with the new messages or, when none
  came, `Continue the conversation from where the record ends.` One that
  missed only prompts gets them as they are.
- `claude-sign-in-error` ends the run failed with Claude Code's message, exit
  1 from `exec`.
- `claude-health` lists Claude as `ready` with its account and version, and
  its models, from Claude Code itself.
- `claude-system-prompt` keeps Claude Code's own system prompt and appends the
  workers section (`worker-section` in [Workers](./workers.md)), then the
  conversation's start instructions, to it; Claude Code's commands, its
  subagents' too, see `SIGMA_ROOT_CONVERSATION` as the id the client chose.
- `claude-offered-sections` [kernel] puts the prompt sections of the
  extensions Claude Code is offered as its own tools before the conversation's
  instructions. Sigma offers it the worker tools (`worker-claude-parent`), so
  their `worker-section` is added.
- `claude-model` hands Claude Code the conversation's model and effort. After
  a switch to another Claude model or effort, the next run switches the live
  process (`set_model`, then `apply_flag_settings` with `effortLevel`) before
  its prompt. Clearing the effort or the model starts a process that resumes
  the session, because Claude Code would clear them to its own default, not
  the person's settings.
- `claude-switch` retells a conversation switched to Claude to a new Claude
  Code session, whole, as `claude-session-gone` does.
- `claude-sign-in` runs `claude auth login`, in [Sign-in](./sign-in.md).
- `claude-compact` keeps Claude Code's own compaction, from `/compact` or its
  own threshold, as a compaction entry holding Claude's summary.
  `conversation/compact` reaches it by sending
  `/compact [instructions]` as the input of whoever asked, in
  [Compaction](./compaction.md). A later run
  whose position the compaction dropped gets a fresh session told the
  conversation, as `claude-session-gone` does.
- `claude-clear` keeps Claude Code's `/clear` as a reset: a new context in the
  transcript, and the next run starts a Claude Code session without the old
  one.
- `claude-environment` starts every Claude Code process, a run's, the probe's
  and `claude auth`'s, without the variables a host Claude Code session sets,
  so a server started inside Claude Code does not pass on that session's
  identity; a provider instance's own `env` still arrives. Each process tells
  the API it is sigma's. Under the Agent SDK its `User-Agent` reads
  `claude-cli/<version> (external, sigma, agent-sdk/<version>, client-app/sigma)`:
  the entrypoint, then the client program. With that entrypoint Claude Code
  2.1.312 also lists its `claude-code-guide` agent type, which it leaves out
  under the SDK's own `sdk-ts`. A program that runs sigma puts its
  own name in the entrypoint by starting the server with
  `SIGMA_CLAUDE_ENTRYPOINT`, so attn can be named `attn`; a provider
  instance's `env` may name another (`CLAUDE_CODE_ENTRYPOINT`). The client
  program is always sigma.
- `claude-title` names a fresh Claude Code session after the conversation's
  title, so Claude Code asks no model for one.
- `claude-tool-search` turns Claude Code's tool search on for sigma's
  sessions when the person's Claude Code settings say `ENABLE_TOOL_SEARCH`
  `auto` or `auto:N` (N from 0 to 100), and leaves any other value alone.

## How to get to it

### People

- Run `sigma exec --provider claude '<prompt>'`, or `sigma exec` with no `SIGMA_MODEL_SCRIPT` when no `default_model` or earlier model choice names another provider; `--auto` allows calls, and `--model` and `--effort` choose the model.
- `sigma login claude` and `sigma logout claude` sign Claude Code in and out (`claude-sign-in`).

### Agents

- Run `sigma exec --provider claude '<prompt>'`, with `--auto` to allow calls, and `--model` and `--effort` to choose the model.
- Call `conversation/start` with `"provider": "claude"`.
- Switch a conversation to Claude, or to another Claude model, with `conversation/select_model`.

### Triggers

- A conversation idle until two minutes before its prompt cache expires,
  with a context of 200,000 tokens or more, compacts (`claude-idle-compaction`).
  The cache lasts 1 hour on a subscription sign-in and 5 minutes on an API key,
  as the last request's usage says.

## Driving it with drive.ts

Preconditions:

- Each journey is its own fresh run, `drive.ts r up --fake-claude <fixture>`
  with the fixture it names, and `drive.ts r down` after it. The fake plays
  one recorded Claude Code process per spawn across the whole run, so a run
  holds one conversation's journey.
- Every conversation names `--provider claude`. Type the prompts exactly as
  written: they are what the recording's user typed.
- What sigma sent Claude Code is in
  `/tmp/sigma-verify/r/evidence/fake-claude/log.ndjson`: one `argv` line per
  spawn (`"spawn": N`) or probe (`"probe": N`), then what it received,
  with `"answered": "can_use_tool"` on a permission answer.
- Take a conversation's id from `drive.ts r rpc conversation/list`; `exec`
  prints only the answer.
- A journey with no `exec` runs `drive.ts r serve` and `drive.ts r client`
  first, and starts its conversation with
  `drive.ts r rpc conversation/start '{"cwd": "/tmp", "id": "<id>", "provider": "claude", "author": {"id": "ada", "name": "ada"}}'`,
  adding `"approvals": "auto"` where the journey says auto.

- **Ask and allow** (`bash_allowed`). Start `ask`, then
  ``drive.ts r say ask 'Run the bash command `touch made.txt` with the Bash tool, then reply with exactly: made'``
  and `drive.ts r timeline ask --until waiting --timeout 30000 --save asking.timeline.txt`:
  `▸ Bash(touch made.txt) · waiting · approval <approval>` over `── waiting`
  and `approval <approval>: allow Bash(touch made.txt)?`. Run
  `drive.ts r allow ask`, which prints
  `allowed approval <approval>: Bash(touch made.txt)`, then
  `drive.ts r timeline ask --until idle --unfolded --timeout 30000 --save allowed.timeline.txt`:
  `▸ Bash(touch made.txt) · done · allowed by ada` over
  `(Bash completed with no output)`, then `sigma: made`. The log holds
  `"behavior":"allow"`.
- **Ask and deny** (`bash_declined`). The same with
  ``'Run the bash command `touch declined.txt` with the Bash tool. If it is not allowed, reply with exactly: declined'``
  and `drive.ts r deny ask`, then
  `drive.ts r timeline ask --until idle --unfolded --timeout 30000 --save denied.timeline.txt`:
  `▸ Bash(touch declined.txt) · denied · denied by ada` over
  `the person did not allow this call`, then `sigma: declined`. The log
  holds `"behavior":"deny"` with
  `"message":"the person did not allow this call"`.
- **Read without asking** (`read`). Start `read`, then
  `drive.ts r say read 'Use the Read tool to read notes.txt, then reply with where the gnome lives, in three words.'`
  and `drive.ts r timeline read --until idle --unfolded --timeout 30000 --save read.timeline.txt`:
  `▸ Read(notes.txt) · done` over the recorded lines
  `1  the gnome lives under the floor`, then
  `sigma: The gnome lives under the floor.`; no approval was asked. The log
  has no `"answered": "can_use_tool"` line. `drive.ts r watch read --save read` holds `input`, an `assistant`
  calling `Read`, its `tool_result`, the answer `The gnome lives under the floor.` and a
  `run_end` `answered`; `docs` holds `usage` with the run's spend.
  A second `watch read --save reopen` shows the same entries. In a fresh run,
  `drive.ts r sigma exec --provider claude 'Use the Read tool to read notes.txt, then reply with where the gnome lives, in three words.'`
  exits 0 with stderr `› Read(<checkout>/notes.txt)` and no denial, stdout
  `The gnome lives under the floor.`
- **Exec denies** (`bash_declined`). Run
  ``drive.ts r sigma exec --provider claude 'Run the bash command `touch declined.txt` with the Bash tool. If it is not allowed, reply with exactly: declined'``:
  exit 0, stderr `› Bash(touch declined.txt)` and
  `denied Bash(touch declined.txt): exec cannot ask, pass --auto to allow calls`,
  stdout `declined`, and the log's answer is a `deny`.
- **Auto** (`bash_allowed`). Run
  ``drive.ts r sigma exec --provider claude --auto 'Run the bash command `touch made.txt` with the Bash tool, then reply with exactly: made'``:
  exit 0, stderr `› Bash(touch made.txt)` with no denial, stdout `made`, and
  the log's answer is an `allow` nobody pressed.
- **Resume** (`died_while_idle`). Run
  `drive.ts r sigma exec --provider claude 'Remember the word PLUM. Reply with exactly: noted'`:
  stdout `noted`. Run `drive.ts r rpc server/stop`, which closes the live
  process (the log gains a `{"spawn":0,"exited":...}` line), `drive.ts r serve`, and
  take the id from `drive.ts r rpc conversation/list`. Run
  `drive.ts r sigma exec --conversation <id> 'Which word did I ask you to remember? Reply with that word only.'`:
  exit 0, stdout `PLUM`. The log's `"spawn": 1` argv has
  `--resume=<spawn 0's --session-id>` and `--resume-session-at=...`: the new
  server resumed Claude Code's session. `drive.ts r watch <id> --save resumed`
  shows both runs' `input`, `assistant` and `run_end` entries.
- **Session gone, then live** (`session_gone`). Run
  `drive.ts r sigma exec --provider claude 'Remember the word PLUM. Reply with exactly: noted'`:
  stdout `noted`. The recording's session was lost after this answer: end
  its process with `kill -9 <pid>`, the `"pid"` on the log's `"spawn": 0`
  line, which a live process survives as a cold start. Then
  `drive.ts r sigma exec --conversation <id> 'Which word did I ask you to remember? Reply with that word only.'`:
  exit 0, stdout `noted`: the recorded model answers the retold
  `Reply with exactly: noted` rather than the question. In the log, `"spawn": 1` has
  `--resume=<spawn 0's --session-id>`, which the recording answers
  `No conversation found with session ID`; `"spawn": 2` has a new
  `--session-id` and received one user message of one text, the record:
  `<message n="1" from="user" name="<you>">` holding
  `Remember the word PLUM. Reply with exactly: noted`,
  `<message n="2" from="assistant">` holding `noted`, the six rules, and
  the question as `<new_message from="user" name="<you>">`. The recording
  was made before that format, so the fake answers as it did then. Then
  `drive.ts r sigma exec --conversation <id> 'Now reply with that word in lowercase.'`:
  stdout `lowercase: plum`, no `"spawn": 3`, and `"spawn": 2` received one more user
  message holding only that prompt: the live process served the run.
  `drive.ts r watch <id> --save live` shows three runs, each ending
  `answered`, and `docs` `usage` counts the third run's spend once.
- **Cut off** (`resume_after_kill`). Start `cut` with `"approvals": "auto"`,
  then
  ``drive.ts r watch cut --submit "Run the bash command `echo started > started.fifo && python3 -c 'import time; time.sleep(120)'` with the Bash tool. If the call is cut off or interrupted, do not run anything again; reply with exactly: resumed ok" --until assistant --timeout 30000``,
  which returns once Claude Code called `Bash` (`say` and a later `watch`
  can miss that entry). `drive.ts r timeline cut --save running.timeline.txt`:
  `▸ Bash(echo started > started.fifo && ...) · running` over `── working`.
  Run `drive.ts r kill-server` and `drive.ts r serve`, then
  `drive.ts r timeline cut --until idle --unfolded --timeout 30000 --save cut-off.timeline.txt`:
  the call reads `· failed` over
  `interrupted; it may or may not have taken effect`, then
  `sigma: resumed ok`. The new server finished the run. The log's
  `"spawn": 1` resumes the session and received
  a record holding `<tool_result n="1" for="<call>" status="interrupted">`
  over `interrupted; it may or may not have taken effect`, ending
  `Continue the conversation from where the record ends.`
  `drive.ts r watch cut --save cut-off` holds one `assistant` calling
  `Bash`, its `tool_result` with that output and `"isError": true`, the
  answer and a `run_end` with `"outcome": "answered"`.
- **Health** (`models`, the default: a plain `drive.ts r up` plays it too).
  Run `drive.ts r serve`, then `drive.ts r rpc providers/list '{}'`: `claude`
  with `"signIn": ["terminal"]` and
  `"health": {"status": "ready", "version": "2.1.310", "account": "person@example.com · Claude Max", ...}`.
  `drive.ts r rpc models/list '{}'`: `claude` with no `defaultModel`, and
  `sonnet`, `fable`, `opus` and `haiku`, each with efforts `low` to `max`.
  The log shows only `"probe"` lines.
- **Model** (`text`). Run
  `drive.ts r sigma exec --provider claude --model haiku --effort low 'Reply with exactly: fixture text ok'`:
  exit 0, stdout `fixture text ok`, and the log's spawn argv holds
  `--model=haiku` and `--effort=low`.
- **Switch model** (`switch_model`). Run
  `drive.ts r sigma exec --provider claude --model haiku 'Reply with exactly: one'`:
  stdout `one`. Run
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "ada", "name": "ada"}, "selection": {"provider": "claude", "model": "sonnet", "effort": "low"}}'`,
  then `drive.ts r sigma exec --conversation <id> 'Reply with exactly: two'`:
  stdout `two`, and no `"spawn": 1`: `"spawn": 0` received
  `{"subtype":"set_model","model":"sonnet"}`, then
  `{"subtype":"apply_flag_settings","settings":{"effortLevel":"low"}}`, then
  the prompt. Clear the effort with
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "ada", "name": "ada"}, "selection": {"provider": "claude", "model": "sonnet"}}'`,
  then
  `drive.ts r sigma exec --conversation <id> 'What were your two previous replies? Reply with just them, separated by a comma.'`:
  stdout `one, two`. The log's `"spawn": 1` argv holds `--model=sonnet`, no
  `--effort`, and `--resume=<spawn 0's --session-id>`: the same session goes
  on in a new process. `drive.ts r watch <id> --save switched` shows a
  `model_changed` entry with each selection between the runs. The answer
  `one, two` is the recording's, not proof that Claude remembers.
- **Instructions** (`text`). Run
  `drive.ts r sigma exec --provider claude --instructions 'Answer in Swedish.' 'Reply with exactly: fixture text ok'`:
  the log's `initialize` holds an `appendSystemPrompt` that is the workers
  section, a blank line, then `Answer in Swedish.`, and
  no `systemPrompt`, and its argv line holds `"rootConversation"` set to the
  conversation's id.
- **Switch to Claude** (`handoff`). Run `drive.ts r serve` and
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp", "provider": "script"}'`.
  Submit three turns, each with
  `drive.ts r watch <id> --submit '<text>' --until run_end`:
  `Remember the word lantern.`, then a 70,000-character turn,
  `"$(head -c 70000 /dev/zero | tr '\0' x)"`, then `Nothing else for now.`
  Run
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "bo", "name": "bo"}, "selection": {"provider": "claude", "model": "haiku"}}'`
  and
  `drive.ts r watch <id> --submit 'Which word did I ask you to remember? Reply with just the word.' --until run_end --save switched`:
  a `model_changed` entry, then the answer `lantern`. The log's `"spawn": 0` has
  a `--session-id` and received one user message of one text, the record of
  all six entries, each of ada's three turns as
  `<message n="..." from="user" name="ada">` and each answer as
  `from="assistant"`, the 70,000-character turn whole, then the question as
  `<new_message from="user" name="ada">`. Switch to `{"provider": "script"}`,
  submit `plum`, switch back to `claude` `haiku`, and submit
  `What was the last thing I said before this message? Reply with just that word.`
  with `--save switched-back`: the answer `plum`, and `"spawn": 1` has a
  new `--session-id` and a record of ten entries: the same six, the first
  question as entry 7, `lantern` as 8, `plum` as 9 and its echo as 10, then
  the new question. The recording was made before this format, so its
  expected messages differ; the fake does not compare, so the log shows what
  sigma sends today.
- **Environment and title** (`text`). From a shell inside a Claude Code
  session (`echo $CLAUDECODE` prints `1`), run
  `drive.ts r sigma exec --provider claude 'Reply with exactly: fixture text ok'`:
  stdout `fixture text ok`. The log's spawn line's `env` holds
  `"CLAUDE_CODE_ENTRYPOINT":"sdk-ts"` and none of `CLAUDECODE`,
  `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_PID` or
  `AI_AGENT`, and its `initialize` holds
  `"title":"Reply with exactly: fixture text ok"`.
- **Tool search** (`text`). Write `{"env":{"ENABLE_TOOL_SEARCH":"auto"}}` to
  `settings.json` in an empty folder, then run
  `CLAUDE_CONFIG_DIR=<folder> drive.ts r sigma exec --provider claude 'Reply with exactly: fixture text ok'`:
  the log's spawn argv holds `--settings` followed by
  `{"env":{"ENABLE_TOOL_SEARCH":"true"},"idleCompaction":false}`. With
  `"false"` there, or no `env`, `--settings` is only `{"idleCompaction":false}`.
- **Stop keeps the process** (`stop_keeps_process`). Start `stop` with
  `"approvals": "auto"`, then
  ``drive.ts r watch stop --submit "Run the bash command `echo started > started.txt && python3 -c 'import time; time.sleep(120)'` with the Bash tool. Then reply with exactly: slept" --until assistant --timeout 30000``,
  `drive.ts r interrupt stop` (`{"withdrawn":[]}`) and
  `drive.ts r timeline stop --until idle --unfolded --timeout 30000 --save interrupted.timeline.txt`:
  the call reads `· failed` over
  `interrupted; it may or may not have taken effect`, then
  `◆ ada interrupted` and `✗ interrupted: aborted`. Run
  `drive.ts r say stop 'Did your last Bash call finish? Reply with exactly one word: finished or interrupted'`
  and
  `drive.ts r timeline stop --until idle --timeout 30000 --save stopped.timeline.txt`:
  `sigma: interrupted` after the question. The log has one `"spawn"` argv
  line, a received `"subtype":"interrupt"` request and no `"exited"` line,
  and the second user message holds only the question.
- **Idle compaction** (`idle_compaction_5m`). Its one run reports a context
  of 226,830 tokens written to the 5-minute cache, so sigma compacts about 3
  minutes after it. Run
  `drive.ts r sigma exec --provider claude 'Reply with exactly: one'`: stdout
  `one`. Take the id from `drive.ts r rpc conversation/list`, then
  `drive.ts r watch <id> --until compaction --timeout 300000 --save idle-compaction`:
  within about 3 minutes of the answer, an `input` entry `/compact` with
  `"author": {"id": "sigma", "name": "sigma"}`, then a `compaction` holding Claude's summary. The log's `"spawn": 0` argv holds
  `--settings {"idleCompaction":false}`, it received `/compact` as its second
  user message, and it then has an `"exited"` line: the process closed after
  the compaction, long before the 30 minutes.
- **Sign-in error** (`auth_failed`). Run
  `drive.ts r sigma exec --provider claude hello`: exit 1, empty stdout,
  stderr `Invalid API key · Please run /login`.
- **Background command** (`bash_background_wake`). The fake plays the
  command's end at once; to see it running, hold it before Claude Code's
  notification: `FAKE_CLAUDE_HOLD_BEFORE=task_notification drive.ts r serve`,
  then `drive.ts r client`, start `bg` with `"approvals": "auto"`, and
  `drive.ts r say bg 'Use the Bash tool with run_in_background set to true to run: sleep 8; echo done. Do not wait for it. Reply with exactly: started'`.
  `drive.ts r timeline bg --until idle --timeout 30000 --save running.timeline.txt`:
  Sigma's answer ending `started`, and under `── idle` the line
  `job command: Start background sleep-then-echo command`. The call's own row
  never shows its job's state (`▸ worked: 1 execute` folded, or
  `▸ Bash(sleep 8; echo done) · done` unfolded, over Claude Code's
  `Command running in background` result): only `state.jobs` says it runs.
  In a second shell, `drive.ts r watch bg --until run_end --timeout 60000 --save woke`,
  which a run that ends before it subscribes would not wake. Then release the
  hold with `kill -USR1 <pid>`, the `"pid"` on the `"spawn": 0` argv line
  of `evidence/fake-claude/log.ndjson`, once its `{"spawn":0,"held":"task_notification"}`
  line shows the hold. Once the watch returns,
  `drive.ts r timeline bg --until idle --save done.timeline.txt`:
  `Start background sleep-then-echo command (job, done): Background command "Start background sleep-then-echo command" completed (exit code 0)`,
  then ``sigma: The background command finished with exit code 0. Its output was `done`.``,
  and no `job` line under `── idle`.
- **Move a running command** (`bash_moved`). Start `mv` with
  `"approvals": "auto"`, then
  `drive.ts r say mv 'Use the Bash tool to wait for the file go. If the command moves to the background, reply with exactly: moved on. When it ends, reply with exactly: it finished'`
  and `drive.ts r timeline mv --until working --shows Bash --unfolded`:
  `▸ Bash(until [ -e go ]; do sleep 0.1; done; echo finished) · running`. Then
  `drive.ts r rpc conversation/background '{"conversation": "mv", "author": {"id": "ada", "name": "ada"}}'`
  answers `"moved": [{"call": "toolu_01BashMovedCall0000001", "job": "b00000001"}]`
  and `"held": []`. The fake waits there for sigma's `background_tasks`
  request, which `evidence/fake-claude/log.ndjson` holds, and plays the rest
  at once:
  `drive.ts r timeline mv --until idle --shows 'it finished' --unfolded --save moved.timeline.txt`
  shows `▸ Bash(…) · done · in background done` over
  `Command was manually backgrounded by user with ID: b00000001. …`,
  `sigma: moved on`, the report
  `Wait for go (job, done): Background command "Wait for go" completed (exit code 0)`
  and `sigma: it finished`. To see the job working, hold the fake as
  **Background command** does. The same call on the idle conversation answers
  `"moved": []` and `"held": []`.
- **Move, then interrupt** (`bash_moved_then_interrupted`). Start `mi` with
  `"approvals": "auto"`, then
  `drive.ts r say mi 'Use the Bash tool to wait for the file go, then for the file never. When a background command ends, reply with exactly: it finished'`,
  `drive.ts r timeline mi --until working --shows Bash --unfolded`, the same
  `conversation/background` call, and
  `drive.ts r timeline mi --until working --shows never --unfolded`: the first
  call reads `done · in background working`, the second `running`, and
  `job command: Wait for go` is under `── working`. `drive.ts r interrupt mi`,
  then
  `drive.ts r timeline mi --until idle --shows 'it finished' --unfolded --save interrupted.timeline.txt`:
  the second call `failed`, `◆ ada interrupted`, `✗ interrupted: aborted`,
  then the moved command's report and `sigma: it finished` in a run nobody
  prompted.
- **Moved at its timeout** (`bash_moved_at_timeout`). Start `mt` with
  `"approvals": "auto"`, then
  `drive.ts r say mt 'Use the Bash tool with a timeout of 5000 ms to wait for the file go. If the command moves to the background, reply with exactly: moved on. When it ends, reply with exactly: it finished'`
  and
  `drive.ts r timeline mt --until idle --shows 'it finished' --unfolded --save timeout.timeline.txt`:
  `▸ Bash(…) · done · in background done` over
  `Command did not complete within its 5s timeout and was moved to the background (ID: b00000001). …`,
  `sigma: moved on`, the same report and `sigma: it finished`. The log holds
  no `background_tasks` request: Claude Code moved it.
- **Move a running subagent** (`agent_moved`). Start `ma` with
  `"approvals": "auto"`, then
  `drive.ts r say ma 'Use the Agent tool to start a general-purpose subagent called Helper, not in the background. If it moves to the background, reply with exactly: moved on. When it ends, reply with exactly what it reported.'`
  and `drive.ts r timeline ma --until working --shows Helper --unfolded`:
  `▸ Agent(Helper) · running · ⧉ Helper working in conversation <n>`. The
  same `conversation/background` call answers
  `"moved": [{"call": "toolu_01AgentMovedCall000001", "job": "a0000000000000001"}]`,
  and
  `drive.ts r timeline ma --until idle --shows 'sigma: helped' --unfolded --save moved.timeline.txt`
  shows `▸ Agent(Helper) · done · ⧉ Helper done in conversation <n>`,
  `sigma: moved on`, the report
  `Helper (job, done): The background agent "Helper" completed: helped` and
  `sigma: helped`, all in one run.
- **Move asked at an approval** (`bash_move_asked_at_approval`). Start `mq`,
  then
  `drive.ts r say mq 'Use the Bash tool to run: touch made.txt; sleep 4; echo finished. Then reply with exactly: done'`
  and `drive.ts r timeline mq --until waiting --unfolded`. The
  `conversation/background` call answers `"moved": []` and
  `"held": [{"call": "toolu_01MoveAtApprovalCall01", "reason": "it has not started"}]`.
  `drive.ts r allow mq`, then
  `drive.ts r timeline mq --until idle --shows 'sigma: done' --unfolded --save allowed.timeline.txt`:
  `▸ Bash(…) · done · allowed by ada` over `finished`, with no
  `in background` on the call and no `background_tasks` request in the log.
- **Background subagent** (`fork_wake`). Start `fork` with
  `"approvals": "auto"`, then
  `drive.ts r say fork 'Use the Agent tool with subagent_type "fork" to have a forked subagent reply with exactly: forked. Then reply with exactly what it said.'`
  and
  `drive.ts r timeline fork --until idle --unfolded --timeout 60000 --save forked.timeline.txt`:
  `▸ Agent(Fork reply test) · done · ⧉ Fork reply test done in conversation <n>`,
  whose output is Claude Code's `Async agent launched successfully.` text,
  then the report
  `Fork reply test (job, done): The background agent "Fork reply test" completed: ...`
  ending `forked`, then Sigma's turns in the same run, the last
  `sigma: forked`.
- **Background subagent asks** (`subagent_background_asks`). Start `par`,
  then
  ``drive.ts r say par 'Use the Agent tool with run_in_background set to true to start a general-purpose subagent that runs the bash command `touch made.txt` with the Bash tool and reports when it is done. Do not wait for it, and do not run it yourself. Reply with exactly: started'``
  and `drive.ts r watch-status par --until waiting --timeout 60000`: the
  tree waits on you. `drive.ts r timeline par --save parent-asking.timeline.txt`:
  `▸ Agent(Create made.txt file) · done · ⧉ Create made.txt file working in conversation <n>`,
  `sigma: started`, and `── working` over `job agent: Create made.txt file`:
  the parent's run stays open while its background subagent works. The
  parent's timeline does not show that its subagent asks; the subagent's
  does: `drive.ts r timeline <n> --until waiting --save sub-asking.timeline.txt`
  shows `▸ Bash(touch made.txt) · waiting` and
  `approval <approval>: allow Bash(touch made.txt)?`. `drive.ts r allow <n>`,
  `drive.ts r watch-status par --until idle --timeout 60000`, then
  `drive.ts r timeline par --until idle --save done.timeline.txt`: the report
  `Create made.txt file (job, done): The background agent "Create made.txt file" completed: ...`
  and Sigma's reply.
- **Job cut off** (`bash_background_cut_off`). Start `jc` with
  `"approvals": "auto"`, then
  `drive.ts r say jc 'Use the Bash tool with run_in_background set to true to run: sleep 600. Do not wait for it. Reply with exactly: started'`
  and `drive.ts r timeline jc --until idle --timeout 30000 --save running.timeline.txt`:
  `sigma: started` over `── idle` and
  `job command: Sleep 600 seconds in background`. Run
  `drive.ts r kill-server` and `drive.ts r serve`, then
  `drive.ts r timeline jc --until idle --timeout 30000 --save cut-off.timeline.txt`:
  `Sleep 600 seconds in background (job, cut off): The background command "Sleep 600 seconds in background" was cut off: Claude Code ended before it did.`,
  and no `job` line.

## Contexts

- **Subagents.** A Claude subagent is listed by `conversation/list` with its
  `lineage` (no `task`), and `conversation/submit` or
  `conversation/select_model` on it answers `TakesNoInput`. Claude Code
  gives its subagents sigma's MCP tools too; a subagent's call runs in its
  own conversation and asks there, and the worker tools refuse it, since a
  subagent is no worker of the tree (`worker-claude-parent`).
- **On a target.** A conversation on a target runs Claude Code with
  remote hands, with only sigma's tools, in [Targets](./targets.md)
  (`target-remote-hands`). Everything above is a local conversation's.
- **Inside an agent.** Sigma leaves out the variables a host Claude Code
  session sets (`claude-environment`). Its `ANTHROPIC` and `CCR` variables
  still reach Claude Code, so start a real-account run without them.
- **Server restart.** A stop closes the live processes, and cuts their jobs off (`claude-job-cut-off`); the next run resumes Claude Code's session where Sigma's transcript ends.
- **No client.** A live process keeps the server up until it is released, 30 minutes after the conversation's last run or its last job's end, so `sigma exec` and attn, which hold no watch, still find it. One that waits to compact keeps it up until its compaction ends.

## Tests

Wire, `packages/sigma/test/timeline.test.ts`:

- claude-job-card, background-count: a background command's call reads working while it works and done after, the conversation lists it as a job meanwhile, and its report comes before Sigma's follow-up

Stack, `packages/sigma/test/stack.test.ts`:

- claude-job-card: a background command cut off by a server stop reads cut off to a client of the next server, and the job's report says so
- claude-exec-deny: sigma exec refuses Claude's calls that would ask
- claude-exec-deny, claude-auto: sigma exec --auto lets Claude's calls run without asking
- claude-environment: a server started with SIGMA_CLAUDE_ENTRYPOINT starts every Claude Code under that entrypoint, as a program that runs sigma names itself
- claude-job-cut-off: a Claude job working when the server is killed is cut off, its parent says so once, and the next run tells Claude Code
- claude-job-cut-off: a Claude job working when the server is stopped with server/stop is cut off, its parent says so once, and the next run tells Claude Code

Provider, `packages/sigma/test/claude.test.ts`:

- claude-answer, provider-claude: Claude's answer through Claude Code is committed as sigma's message
- claude-system-prompt, worker-section: Claude Code keeps its own system prompt, adds sigma's workers section and the conversation's instructions, and its commands know the conversation by the id its client chose
- claude-approval: a command Claude wants to run waits for a person, and Claude Code hears the answer
- job-move, claude-approval: a move leaves a Claude Code call that waits for a person, saying it has not started, and once allowed the call runs in the foreground to its result and is no job
- job-move, claude-command-job, claude-wake: a person moves a Claude Code command to the background before Claude Code has announced it as a task: Claude Code moves it once it has, the command is a job before its call reads moved, the run answers, and the command's end starts a run with its report
- job-move, claude-stop: interrupting a Claude Code run after a move stops the run and leaves the moved command working, and its end starts a run with its report
- claude-command-job, claude-wake: a command Claude Code moves to the background by itself at the command's timeout is a job while it works, and its end starts a run with its report
- job-move, claude-job-report, subagent-claude: a person moves a Claude Code subagent that holds the run to the background: the move answers with its job, the subagent's call gets its result and the parent goes on, and the subagent's end is reported in the parent
- claude-read: Claude reads files without asking and the read shows as a call and its result
- claude-resume, claude-live: a Claude Code process that exits while it waits for the next run is replaced by one that resumes where sigma's transcript ends
- claude-session-gone: when Claude Code lost the session, a fresh one is given the conversation so far
- claude-live, cache-claude-turns: the next run reaches the Claude Code process that served the last one, told only its prompt, and what the process spent counts once
- claude-idle-release: a live Claude Code process closes after the idle period, and the next run resumes its session
- claude-idle-compaction: an idle Claude conversation past 200,000 tokens compacts once, two minutes before its prompt cache expires, then its process closes
- claude-idle-compaction: a conversation whose last request wrote the 5-minute cache compacts three minutes into its pause
- claude-idle-compaction, claude-idle-release: a short context, or claude_idle_compaction = false, closes after the idle period without compacting
- server-idle-exit, claude-idle-release: a live Claude Code process keeps the server up after its client leaves, until the process closes
- server-stop, claude-live: stopping the server closes its live Claude Code processes at once
- claude-sign-in-error: a signed-out Claude Code fails the run with its own words
- claude-model: the conversation's model and effort reach Claude Code
- claude-model, claude-live: a switch of model and effort reaches the live Claude Code process, and clearing the effort resumes the session in a new one
- claude-cut-off: a run cut off by a server stop resumes, and Claude Code is told which call was cut off
- claude-stop, claude-live: stopping a run mid-call interrupts Claude Code's turn, and the next prompt goes to the same process, told only that prompt
- claude-stop, claude-resume: a Claude Code process that does not end its turn after a stop is closed, and the next run resumes, told which call was cut off
- claude-stop: a run stopped as Claude Code goes on from an approval stays stopped, and nothing runs until the next prompt
- claude-resume: a run that answered before the server stopped is not run again
- claude-read: a skill Claude Code runs shows as its call and result, and Claude answers from it
- claude-job-report, claude-wake: a background subagent that ends during the run reports in it, Claude's turn after the report is that run's answer, and the next prompt gets its own
- claude-wake, claude-command-job: a background command that ends after its run wakes the conversation, which shows its report and Claude's follow-up in a run nobody prompted
- claude-job-report, subagent-claude: a background subagent's approval waits in its own conversation after its parent's turn ended, and once answered its report and Claude's follow-up end the parent's run
- interrupt-idle, claude-job-report: stopping a Claude run leaves its background command working, and stopping the idle conversation stops the command through Claude Code
- claude-subagent-command, subagent-claude: a background command a foreground Claude subagent starts ends with the subagent, and is a job of neither conversation
- claude-subagent-command, claude-wake, claude-job-report: a background Claude subagent's command outlives the subagent, and its end wakes the subagent, whose second report wakes the parent
- claude-sign-in: signing in to Claude runs Claude Code's own sign-in in a terminal with the provider's environment, then names the account
- compact-rpc, claude-compact: conversation/compact compacts a Claude conversation by sending Claude Code /compact with the instructions, and answers once it has
- claude-compact, claude-session-gone: a resume at a position Claude Code compacted away starts a fresh session told the conversation
- claude-clear: /clear starts a new context in the transcript, and the next run starts a Claude Code session without it
- claude-auto: in a conversation started without asking, a call Claude Code would ask about runs, allowed for it
- claude-health: Claude Code says once how it is signed in and which models it offers, without asking Claude anything
- claude-switch: switching to Claude from another provider retells the conversation to a new Claude Code session
- claude-switch: a conversation longer than 64,000 characters is retold to Claude whole
- claude-switch: no tool result or person's name can forge an entry in the conversation retold to Claude
- claude-environment: a server started inside a Claude Code session hands none of that session's variables to the Claude Code it starts, each says sigma started it, and the provider's own environment still arrives
- claude-environment: a provider instance that names its own entrypoint starts Claude Code under that entrypoint, still as sigma's
- claude-title: a fresh Claude Code session is named after the conversation's first prompt, so Claude Code asks no model for a name
- claude-tool-search: tool search set to auto in the person's Claude Code settings is turned on for sigma's sessions, and any other value is left alone

Live, `packages/sigma/test/live.test.ts`, the real Claude Code on a tape:

- job-move, claude-command-job, claude-wake: the real Claude Code moves a running command to the background when a person asks, so the command is a job, its call reads Claude Code's word of the move, the run answers, and the command's end starts a run with its report
- job-move, claude-job-report, subagent-claude: the real Claude Code moves a subagent that holds the run to the background when a person asks, so the subagent is a job, the parent goes on, and the subagent's end is reported in the parent
- claude-subagent-command, subagent-claude, claude-environment: the real Claude Code ends a foreground subagent's background command with the subagent, so neither conversation has a job, and tells its model that sigma started it
- claude-resume, fork-at-entry: the real Claude Code forks a conversation mid-way and at its end, and each fork's model is sent exactly what the conversation held at that entry
- claude-resume: the real Claude Code resumes a conversation's session after its server was killed, and its model is sent what was said before the kill
- claude-session-gone: the real Claude Code that no longer holds a conversation's session is given a fresh one, and its model is sent the conversation so far as a record

Package, `packages/claude/test/claude.test.ts`:

- claude-live, claude-resume: an edit to the context closes the live process and starts a fresh session told the edited conversation
- claude-live: a reset between runs closes the live process, and the next run starts a fresh session
- claude-read: parallel calls of one response are each committed with the result Claude Code returned
- claude-resume: a fork of a Claude conversation forks Claude Code's session at the fork's position
- claude-resume: what each run spent is added to the conversation's usage, once, when each run starts its own process
- claude-switch, claude-live: switching to Claude from another provider retells the conversation to a new Claude Code session
- claude-offered-sections: Claude Code's system prompt gets the sections of the extensions it is offered, before the instructions, and no others

Package, `packages/hosted/test/outside-a-run.test.ts`, over a scripted connection:

- hosted-outside-a-run: a job that outlives its run reports in a wake run, which sends the harness nothing
- hosted-outside-a-run: a job that ends while its run serves reports in that run, before its answer
- hosted-outside-a-run: a wake with no job's end before it is committed as the harness continuing on its own
- hosted-outside-a-run: a run ends when the harness's turn is over, not at an answer the turn goes on past
- hosted-outside-a-run: a call the harness makes in a turn it began by itself waits for the wake run, and is committed in it
- hosted-outside-a-run: a background job the harness starts as its run is stopped is a job of the conversation from the next run on, and its end reports
- hosted-outside-a-run: a command the harness moves to the background as its run is stopped, and which ends before the next run, is recorded by the run its end starts, with its report
- hosted-outside-a-run: a subagent the harness moves to the background as its run is stopped, and which ends before the next run, is recorded ended by the run its end starts

## Gotchas

- Claude Code moves a call only once it has announced it as a task: a
  subagent at once, a command about 3 s after it starts (measured on Claude
  Code 2.1.312). `conversation/background` before that answers the call as
  held, with
  `Claude Code has not started it as a task, and moves it if it does`,
  and sigma asks Claude Code as soon as the task is announced. A call Claude
  Code runs as no task, such as a read or a fetch, gets the same answer and
  stays. The request is dropped when the turn ends or the process closes, and
  a refusal Claude Code gives then is not told: the call goes on holding the
  run. A call that waits for a person is answered `it has not started`, and
  nothing is kept for it. A call of sigma's own tools, as a conversation with
  remote hands makes, moves like any other (`job-move` in
  [Tools](./tools.md)).
- A move's answer can come a moment before the commit that lists its job:
  wait for the job in the `jobs` document before `job/stop` on it.
- A background command Claude Code starts, or moves, in the moment a run is
  stopped goes on working, and is a job from the next run on: the person's
  next prompt, or the run its end starts. Until then nothing lists it, and
  an interrupt of the idle conversation does not stop it. If its Claude
  Code process closes before that run, the command ends with the process
  and is never listed.
- A moved call's result is Claude Code's: it names the task and the file its
  output goes to, not the person who asked.
- A command whose `timeout` comes before Claude Code announces it, in its
  first 3 s or so, is announced in the background from the start, as one
  started with `run_in_background`.
- A moved subagent keeps its parent's run open until it ends, as a subagent
  started in the background does.
- A new recording comes from a real Claude Code through
  `packages/sigma/test/support/record-claude`: give it to a server as the
  Claude executable with `RECORD_CLAUDE_TO=fixtures/claude/<name>.ndjson`.
  It holds the process open until Claude Code's `idle`, so every turn ends
  with `result` then `idle`. It leaves out the machine's own skills, commands
  and hooks, but what Claude writes may quote your settings or CLAUDE.md:
  read the file before committing it.
- Processes that run at once, as a worker's Claude Code beside its parent's,
  write between each other's lines; the recorder marks each line with its
  process and writes one segment per spawn, in the order they started.
- `packages/sigma/test/support/record-claude-fixtures.ts <journey>` records
  the provider tests' journeys on claude-haiku-5-5 with your sign-in, and
  `derive-claude-fixtures.ts` then rebuilds `subagent_working` from them.
  Claude Code sometimes starts a subagent in the background: a `subagent`
  recording with `background_tasks_changed` is not the foreground journey its
  tests describe, so record it again.
- The fake does not run Claude Code's tools: no `made.txt` appears, and a
  call's result is the recorded one. Prove sigma's side by the timeline, the
  commits and the log.
- The fake plays its recording whatever it is sent, and a spawn past the
  recording's last process waits forever: a second conversation in the same
  run stalls. Start a new run for each journey.
- A conversation's next run goes to its live process, which plays on in the
  recording's same spawn. A recording whose runs each started a process
  (`died_while_idle`, `clear`, `compaction_resume`) needs that process gone
  first: `kill -9` its pid from the log, or `rpc server/stop` and `serve`.
  A prompt sent to a live process past its recording stalls.
- Every Claude run keeps the server up for 30 minutes after it: end a journey
  with `drive.ts r rpc server/stop`, or `down`.
- `idle_compaction` and `idle_compaction_5m` reach their long context through
  50,000 filler words of start instructions, cut from the recordings: the fake
  does not compare what sigma sends. Their compaction comes 58 and 3 minutes
  after the last run, by the time of the request.
- A conversation's directory is the checkout for `exec`; the
  recording's `<workspace>` paths become it.
- A call Claude Code allows on its own, by its settings or because it only
  reads, runs without an approval.
- Sigma starts Claude Code with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1`:
  without it the SDK swallows `session_state_changed`, and a run, which ends
  at `idle`, never ends. A recording with `sdk_host_only` on those frames was
  made without it; strip the flag.
- Claude Code 2.1.312 does not go idle while a background subagent works,
  so its parent's run lasts until the subagent ends, and Claude Code's own
  interrupt kills it (`task_notification` `stopped`). A background command
  outlives both, and only a wake, `interrupt-idle` or `job-stop` reaches it after.
- After a cut-off, Claude Code's resume says the command
  `didn't finish before the previous session end`, but the command it
  started may still be running, orphaned: Claude Code no longer tracks it,
  and sigma does not end it (seed `s-53bxhk`).
- A report held by a live process that no run took is committed when the
  process closes, but not on a server stop, where the harness closes first:
  that report is lost (seed `s-5rkpts`).

## With a real account

Proves what Claude Code does today: its real tools, its session files, and the
model following the prompt. Follow the skill's
[Real accounts](../SKILL.md#real-accounts): one run,
`drive.ts r up --real-claude`, whose Claude Code sessions land in your own
Claude Code configuration (`$CLAUDE_CONFIG_DIR`, or `~/.claude`). First run
`drive.ts r serve` and `drive.ts r rpc providers/list '{}' --timeout 60000`:
`claude` is `ready` with a version and your account and plan (SKILL.md's
First check says why that matters). Otherwise stop and report what it shows. Run
`drive.ts r client`, and give every `timeline --until` and every
`watch --until` `--timeout 120000`.
Keep `evidence/`. No step needs a person. The run leaves out your own Claude
Code settings (SKILL.md's Real accounts says why), so Claude Code's defaults
decide instead of them: a `touch` asks, a `Read` does not.

- **Ask, allow, resume.**
  `drive.ts r rpc conversation/start '{"cwd": "/tmp/sigma-verify/r", "id": "ask", "provider": "claude", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say ask 'Use the Bash tool to run exactly: touch /tmp/sigma-verify/r/touched  Then reply with one word: done'`,
  `drive.ts r timeline ask --until waiting --timeout 120000`: an
  `approval <approval>: allow Bash(touch /tmp/sigma-verify/r/touched)?` line.
  `drive.ts r allow ask`, then
  `drive.ts r timeline ask --until idle --unfolded --timeout 120000 --save allowed.timeline.txt`:
  the `Bash` call `· done · allowed by ada` and `sigma: done`, and
  `/tmp/sigma-verify/r/touched` exists. `drive.ts r client-stop`,
  `drive.ts r rpc server/stop`, then
  `drive.ts r sigma exec --conversation ask 'Which path did you touch earlier in this conversation? Reply with the path only.'`:
  stdout `/tmp/sigma-verify/r/touched`.
- **Read without asking.** `drive.ts r sigma exec --provider claude 'Use the Read tool to read README.md, then reply with its first heading only.'`:
  stderr `› Read(<checkout>/README.md)` and no denial, stdout `Sigma`, the
  checkout's `README.md` heading.
- **Exec denies.** `drive.ts r sigma exec --provider claude 'Use the Bash tool to run exactly: touch /tmp/sigma-verify/r/denied  If it is not allowed, reply with one word: refused'`:
  the denial on stderr and no file. With `--auto` and `.../auto`, the file
  exists.
- **Cut off.** Start
  `drive.ts r rpc conversation/start '{"cwd": "/tmp/sigma-verify/r", "id": "cut", "provider": "claude", "approvals": "auto", "author": {"id": "ada", "name": "ada"}}'`,
  then
  `drive.ts r say cut 'Use the Bash tool to run exactly: echo started > /tmp/sigma-verify/r/started && sleep 120  If the call is cut off or interrupted, do not run anything again; reply with exactly: resumed ok'`,
  and run `test -e /tmp/sigma-verify/r/started` until it succeeds, so the
  call is running. `drive.ts r kill-server`, `drive.ts r serve`, then
  `drive.ts r timeline cut --until idle --unfolded --timeout 120000 --save cut-off.timeline.txt`:
  the call's result `interrupted; it may or may not have taken effect`, then
  `sigma: resumed ok`. `drive.ts r watch cut --save cut-off` holds one
  `Bash` call, not two.
- **Stop keeps the process.** Start
  `drive.ts r rpc conversation/start '{"cwd": "/tmp/sigma-verify/r", "id": "stop", "provider": "claude", "model": "haiku", "approvals": "auto", "author": {"id": "ada", "name": "ada"}}'`,
  then
  `drive.ts r say stop "Use the Bash tool to run exactly: echo started > /tmp/sigma-verify/r/started && python3 -c 'import time; time.sleep(120)'  Then reply with exactly: slept"`,
  wait for `/tmp/sigma-verify/r/started`, and note the `claude` pid under
  the server (`pgrep -P <server pid> -l`). `drive.ts r interrupt stop`, then
  `drive.ts r timeline stop --until idle --unfolded --timeout 120000 --save interrupted.timeline.txt`:
  the call's result `interrupted; it may or may not have taken effect` and
  `◆ ada interrupted`, the same `claude` pid, and no child under it.
  `drive.ts r say stop 'Did your last Bash call finish? Reply with exactly one word: finished or interrupted'`
  and `drive.ts r timeline stop --until idle --timeout 120000 --save stopped.timeline.txt`:
  `sigma: interrupted`, still the same pid. The session file under your Claude Code
  configuration's `projects/` holds Claude Code's own rejected result and
  `[Request interrupted by user for tool use]`, then the question alone, and
  the question's request reads the earlier requests' cache. Stopping a
  foreground subagent's Bash call and stopping Claude mid-text keep the pid
  the same way; the subagent's conversation ends `interrupted`, and after a
  text stop the session holds the cut-off text and
  `[Request interrupted by user]`.
- **A background command wakes the conversation.** Start
  `drive.ts r rpc conversation/start '{"cwd": "/tmp/sigma-verify/r", "id": "bg", "provider": "claude", "model": "haiku", "approvals": "auto", "author": {"id": "ada", "name": "ada"}}'`,
  then
  `drive.ts r say bg 'Use the Bash tool with run_in_background set to true to run: sleep 20; echo done. Do not wait for it. Reply with exactly: started'`
  and `drive.ts r timeline bg --until idle --timeout 120000 --save started.timeline.txt`:
  the answer, with a `job command: ...` line under `── idle`, and one
  `run_end` (`watch bg`). About 20 s later, without saying anything,
  `watch bg --until run_end --timeout 120000` returns, and
  `drive.ts r timeline bg --save woke.timeline.txt` holds the report
  `<title> (job, done): ...` and Claude's follow-up, with no `job` line. A fresh `watch bg` holds a `job_report`
  entry for the command (`status` `done`), Claude's follow-up and a second `run_end`, and `jobs`
  shows the job `done`. The session file under your Claude Code configuration's `projects/` holds one prompt
  from sigma: the follow-up turn's only input is Claude Code's own `<task-notification>`.
- **Health and model.** `drive.ts r rpc providers/list '{}' --timeout 60000`:
  `claude` `ready` with the Claude Code version installed now.
  `drive.ts r rpc models/list '{}'` lists today's models.
  `drive.ts r sigma exec --provider claude --model haiku --effort low 'Reply with one word: ok'`:
  the newest session file under your Claude Code configuration's `projects/`
  holds `"model":"claude-haiku-...`.
- **Switch model.** `drive.ts r sigma exec --provider claude --model haiku 'Reply with exactly: one'`,
  then
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "ada", "name": "ada"}, "selection": {"provider": "claude", "model": "sonnet", "effort": "low"}}'`
  and `drive.ts r sigma exec --conversation <id> 'Reply with exactly: two'`:
  stdout `two`, and the session file (the newest under your Claude Code
  configuration's `projects/`) shows a `/model` command, `Set model to
sonnet (claude-sonnet-...)`, and the answer `two` from a
  `claude-sonnet-...` model, with no second session file. Select
  `{"provider": "claude", "model": "sonnet"}` and send
  `What were your two previous replies? Reply with just them, separated by a comma.`:
  stdout `one, two` from `claude-sonnet-...`, in the same session file.
  A switch to another model misses the prompt cache (the answer's
  `cache_miss_reason` is `model_changed`); an effort switch on one model, or
  `sonnet` to `sonnet[1m]`, reads it.
- **Switch to Claude.** Drive the faked step above against the real Claude
  Code, without the long turn: start a `script` conversation, submit
  `Remember the word lantern.`, switch to `claude` `haiku`, and submit
  `Which word did I ask you to remember? Reply with just the word.`: the
  answer is `lantern`.
- **Title.** `drive.ts r sigma exec --provider claude 'Reply with one word: ok'`:
  the newest session file under your Claude Code configuration's `projects/`
  holds a `custom-title` line with `"customTitle":"Reply with one word: ok"`
  and no `ai-title` line, which Claude Code writes after asking a model for a
  name.
- **Sign-in error.** In a second run, `drive.ts r2 up --real-claude`, run
  `ANTHROPIC_API_KEY=sk-ant-not-a-key drive.ts r2 sigma exec --provider claude hi`,
  which starts the server with that key: exit 1 and Claude Code's own message,
  today `Invalid API key · Fix external API key`. `drive.ts r2 down`.

Where Claude Code is signed in by something `claude auth logout` does not clear, its environment as in a
cloud session that runs sigma, or an Anthropic profile in `~/.config/anthropic`, `sigma logout claude`
refuses, naming it, and Claude stays `ready` (`signout` in [Sign-in](./sign-in.md)). Claude Code finds that
profile through `ANTHROPIC_CONFIG_DIR`, `XDG_CONFIG_HOME` or `HOME`, never `CLAUDE_CONFIG_DIR`, so a provider
whose `config_dir` is a scratch folder still reads the person's own profile unless its `env` sets
`ANTHROPIC_CONFIG_DIR` too.
