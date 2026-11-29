# Crash recovery

A run cut off by a crashed server carries on when the server comes back. The
client that was watching reconnects, starts a new server if none runs, and
shows the answer the restarted run gives. A call that was running when the server died is
recorded as interrupted and the model carries on; a local command one of
sigma's own tools started, and the crash left running, is killed before the
run resumes. Claude Code and the commands it runs are not yet covered. A run that crashes the
server three times in a row ends instead of looping.

## Sub-features

- `crash-tui` finishes the answer in the open TUI after the server is killed.
- `crash-exec` finishes the answer for a waiting `sigma exec`, which exits 0.
- `crash-committed` commits the answer once, in a run that ends `answered`.
- `crash-call` records a running call as
  `Tool bash was interrupted and may have partially run` and goes on.
- `crash-command-once` kills a local command the crash left running, before
  the restarted server resumes any run, so a rerun of it is the only copy. A
  command whose record cannot be written is killed at once and fails with
  `spawn_error`, since a crash would leave it running unseen.
- `crash-limit` ends the run with `restart_limit` after the server stopped
  during it three times in a row.
- `crash-claude` resumes a Claude Code run whose server was killed while a
  subagent worked: the cut-off `Agent` call is recorded as interrupted, the
  subagent ends `interrupted`, and Claude Code is resumed to carry on.
- `crash-claude-settled` does not run a finished Claude Code answer again when
  the server dies after it.

## How to get to it

### People

None.

### Agents

None.

### Triggers

- The server dies (SIGKILL, power loss) while Sigma is answering, a call runs, or a Claude Code subagent works. The run resumes when the next server starts for that home, whoever starts it.

## Driving it with drive.ts

Preconditions:

- Write the script to a file and start the run with
  `drive.ts r up --script <file>`; a run without `--fake-claude` plays the
  `models` recording, so Claude is signed in and never answers.
- The Claude steps start the run with `drive.ts r up --fake-claude <fixture>`
  and no script.
- A run whose script is
  `[{"text": "one two three four five six seven eight nine ten", "delayMs": 300}]`;
  for `crash-call`, a run whose script is
  `[{"text": "waiting", "tool": {"name": "bash", "input": {"command": "sleep 5; echo slept"}}}, {"text": "carried on"}]`.

- The steps without the TUI start a conversation with
  `drive.ts r rpc conversation/start '{"cwd":"/tmp","author":{"id":"ada","name":"ada"}}'`,
  adding `"approvals":"auto"` where the TUI step had `--auto` and
  `"provider":"claude"` where it had `--provider claude`; the reply names
  the conversation, `<id>`. Nothing brings a killed server back but the next
  `drive.ts r serve`, which stands for whoever starts it. The `client`
  window ends with the server it watched: run `drive.ts r client` again after
  that `serve` when more than a few steps follow.

- **Kill mid-answer.** Run `drive.ts r serve`, `drive.ts r client`, start a
  conversation, `drive.ts r say <id> count`, and kill once the answer
  reaches `three`:
  `drive.ts r timeline <id> --shows three --save before-kill.timeline.txt && drive.ts r kill-server`.
  The saved print ends with the streaming answer, such as
  `sigma: one two three four five  …`, over `── working`.
- **Recovered.** Run `drive.ts r serve`, then
  `drive.ts r timeline <id> --until idle --timeout 30000 --save recovered.timeline.txt`
  and `drive.ts r doctor`. The cut-off partial stays as a row of its own
  (`sigma: one two three four five six seven `), then the whole answer
  `sigma: one two three four five six seven eight nine ten` over `── idle`,
  and a new server pid.
- **Kill mid-answer, in the TUI** (TUI-only, `crash-tui`). In a fresh run
  with the same script, run `drive.ts r serve`, `drive.ts r tui start`,
  `drive.ts r tui wait READY`, `drive.ts r tui type count`,
  `drive.ts r tui key Enter`, `drive.ts r tui wait three`,
  `drive.ts r tui screen before-kill`, `drive.ts r kill-server`.
- **Recovered, in the TUI** (TUI-only, `crash-tui`). Run
  `drive.ts r tui wait --timeout 30000 ten`,
  `drive.ts r tui wait READY`, `drive.ts r tui screen recovered`, and
  `drive.ts r doctor`. The whole answer under `SIGMA`, and a new server pid.
- **Committed once.** Run `drive.ts r rpc conversation/list` and
  `drive.ts r watch <id> --save recovered`. What was said before the crash
  stays as a `pi.assistant` entry with `"stopReason": "aborted"`, then the
  run is answered once after it, and one `sigma.run_end` says `answered`.
- **Exec.** In a fresh run with the same script, run `drive.ts r serve`, then
  `drive.ts r sigma exec count > /tmp/sigma-verify/r-exec.txt &`. `sigma`
  prints stdout as it arrives: once that file shows `three`, run
  `drive.ts r kill-server`, then `wait`. The saved `sigma` output keeps the
  words printed before the crash, then the restarted run's whole answer on a
  new line (`one two three ` then `one two three four … ten`), and exit 0.
- **Call cut off.** In the `crash-call` run, run `drive.ts r serve`,
  `drive.ts r client`, start a conversation with `"approvals":"auto"`,
  `drive.ts r say <id> nap`, and kill once the call runs
  (`▸ bash(sleep 5; echo slept) · running`):
  `drive.ts r timeline <id> --shows 'bash(sleep 5; echo slept) · running' && drive.ts r kill-server`.
  Then `drive.ts r serve` and
  `drive.ts r timeline <id> --until idle --timeout 30000 --unfolded --save call-cut-off.timeline.txt`.
  The first call reads `▸ bash(sleep 5; echo slept) · failed` over
  `Tool bash was interrupted and may have partially run`; the restarted script
  calls it again, which reads `· done` over `slept`, then
  `sigma: carried on`. `watch <id>` shows
  the interrupted `pi.tool-result` with `"isError": true` and one
  `sigma.run_end` with `"outcome": "answered"`.
- **Command runs once.** As **Call cut off**, with the command
  `echo $$ >> /tmp/sigma-verify/r/pids; sleep 8; echo slept`, and the wait
  for `bash(echo`. Before `kill-server`, once `pids` has a line,
  `ps -o stat= -p <first pid in pids>` shows it running. Once
  `pids` has a second line, the first pid is gone from `ps` and the second
  runs; `ls /tmp/sigma-verify/r/home/processes` lists only the second, and
  nothing once the run ends
  (`drive.ts r timeline <id> --until idle --timeout 30000`).
- **Limit.** In a fresh `count` run, start the conversation and the answer
  as in **Kill mid-answer**. Each killed attempt leaves its partial answer
  committed as a row, so for `k` from 1 to 3 wait until `k` timeline lines
  show `three` (`k - 1` earlier partials plus the live attempt), then kill
  and start the next server:
  `for k in 1 2 3; do until [ "$(drive.ts r timeline <id> | grep -c three)" -ge $k ]; do :; done; drive.ts r kill-server; drive.ts r serve; done`.
  Then
  `drive.ts r timeline <id> --until idle --timeout 30000 --save restart-limit.timeline.txt`:
  three partial rows (`sigma: one two three four five six `), then
  `✗ restart_limit: the server stopped during this run 3 times in a row` over
  `── idle`. The view's last entry is a `sigma.run_end` with
  `"outcome": "restart_limit"`.

- **Claude subagent cut off.** In a run started with
  `drive.ts r up --fake-claude subagent_working`, run `drive.ts r serve`,
  `drive.ts r client`, start a conversation with
  `"provider":"claude","approvals":"auto"`, and send what the recording's
  user typed,
  `drive.ts r say <id> 'Use the Task tool to start a general-purpose subagent that reads notes.txt with the Read tool and reports where the gnome lives. Do not read it yourself. Then reply with where the gnome lives, in three words.'`.
  Once `drive.ts r timeline <id>` shows
  `▸ Agent(Locate gnome in notes.txt) · running · ⧉ Locate gnome in notes.txt working in conversation <subagent>`
  and `drive.ts r timeline <subagent> --shows 'Read(' --timeout 120000`
  returns, run `drive.ts r timeline <id> --save before-kill.timeline.txt`
  and `drive.ts r kill-server`. Then `drive.ts r serve` and
  `drive.ts r timeline <id> --until idle --timeout 30000 --unfolded --save recovered.timeline.txt`:
  the call reads
  `▸ Agent(Locate gnome in notes.txt) · failed · ⧉ Locate gnome in notes.txt failed in conversation <subagent>`
  over `interrupted; it may or may not have taken effect`, and
  `sigma: resumed ok` follows. Where the TUI's card read `interrupted`, the
  timeline's agent reads `failed`, not `cut off`.
  `drive.ts r timeline <subagent>` ends
  `✗ interrupted: Claude Code ended before the job did`. `rpc conversation/list` shows
  the parent `answered` with `"said": "resumed ok"` and the subagent
  `interrupted`; `watch <parent>` shows the cut-off Agent call's
  `pi.tool-result` `interrupted; it may or may not have taken effect`, the
  answer `resumed ok`
  and one `sigma.run_end` with `"outcome": "answered"`, and `watch <subagent>`
  ends with one `sigma.run_end` with `"outcome": "interrupted"`. In
  `evidence/fake-claude/log.ndjson` spawn 0 has `--session-id`, spawn 1 has
  `--resume-session-at` and received the user message `Your Agent call
toolu_01FRRPpVEFf9Yhtae39dpsvM was cut off: interrupted; it may or may not
have taken effect`.
- **Claude answer already finished.** In a run started with
  `drive.ts r up --fake-claude crash_points`, run `drive.ts r serve`,
  `drive.ts r client`, start a conversation with
  `"provider":"claude","approvals":"auto"`, send the recording's prompt,
  `drive.ts r say <id> 'First write one short sentence saying that you will read the notes. Then use the Read tool to read notes.txt. Then reply with where the gnome lives, in three words.'`,
  and run
  `drive.ts r timeline <id> --until idle --timeout 30000 --save before-kill.timeline.txt`:
  `▸ worked: 1 read`, then `sigma: The gnome lives under the floor.` over
  `── idle`. Run `drive.ts r kill-server`, `drive.ts r serve` and
  `drive.ts r doctor`, which shows a new server.
  `drive.ts r timeline <id> --until idle --save after-restart.timeline.txt`
  prints the same rows, and the log in `evidence/fake-claude/log.ndjson` has
  spawn `0` only: nothing runs the answer again.

## Contexts

- **Provider.** On every provider a running call is recorded as interrupted. Claude Code is also told which calls were cut off.

## Tests

Screen, `packages/sigma/test/screen.test.ts`:

- crash-tui: the open TUI finishes the answer after the server is killed mid-answer

Stack, `packages/sigma/test/stack.test.ts`:

- crash-committed: a run cut off by a crashed server is answered once after the server comes back
- crash-limit, conversation-ended: a run that keeps crashing the server stops after three tries instead of looping, and the conversation list says why
- crash-claude-settled: a Claude Code answer committed before the server was killed is not run again
- crash-exec: a run cut off by a crashed server finishes after the server comes back, and sigma exec prints it and exits 0
- crash-call: a call cut off by a crashed server is recorded as interrupted and the run carries on
- crash-command-once: a command cut off by a crashed server is killed before the run resumes, so its rerun is the only copy
- crash-claude: a Claude subagent cut off by a crashed server ends interrupted, and nothing runs it on its own

Package, `packages/env/test/env.test.ts`:

- crash-command-once: a command whose record cannot be written fails with spawn_error and is not left running

## Gotchas

- Each server start begins the script from its first step, so the restarted
  server answers with the same scripted text, and calls the same tool again.
- `crash_points` plays its whole journey the moment the prompt arrives (the
  sentence, the `Read`, `The gnome lives under the floor.`) and then waits, so no kill lands
  inside the run; only `subagent_working` stalls, at the subagent's call.
  Killing in the middle of a recorded Claude answer needs a helper that holds
  the fake `claude` at a frame.
- Kill only with `kill-server`, which checks the pid holds this run's home.
- Between kills, wait for one more line with `three`: each aborted partial
  stays as a row, and a kill before the run restarts does not count.
- The `count` answer lasts 3 s, and each `drive.ts` command takes most of a
  second to start: keep `kill-server` on the same line as the wait for
  `three`. A kill a few commands later lands after the answer ended, and
  nothing is cut off.

## With a real account

Proves that a real Claude Code, not a recording, is resumed after the server
dies while its subagent works. Follow the skill's
[Real accounts](../SKILL.md#real-accounts): one run,
`drive.ts r up --real-claude`, then `drive.ts r serve` and
`drive.ts r rpc providers/list '{}' --timeout 60000`: `claude` is `ready`
with a version.
Otherwise stop and report what it shows. Give every `timeline --until`
`--timeout 120000`, and keep `evidence/`. No step needs a person. The plain
call cut off by a kill is Claude's **Cut off** step in [Claude](./claude.md#with-a-real-account).

- **Subagent cut off.** Run `drive.ts r client`, start a conversation with
  `drive.ts r rpc conversation/start '{"cwd":"/tmp","author":{"id":"ada","name":"ada"},"provider":"claude","approvals":"auto"}'`,
  then
  `drive.ts r say <id> 'Use the Task tool to start a general-purpose subagent that runs the Bash command sleep 90 and then reports done. Do not run anything yourself. If the Agent call is cut off or interrupted, do not start another subagent; reply with exactly: resumed ok'`.
  Once `drive.ts r timeline <id>` shows the Agent call
  `⧉ … working in conversation <subagent>` and
  `drive.ts r timeline <subagent> --shows 'Bash(sleep' --timeout 120000`
  returns (`sleep 90` alone matches the subagent's brief at once), run
  `drive.ts r timeline <id> --save before-kill.timeline.txt` and
  `drive.ts r kill-server`. Then `drive.ts r serve` and
  `drive.ts r timeline <id> --until idle --timeout 120000 --unfolded --save recovered.timeline.txt`:
  the Agent call is no longer `working`, its output reads
  `interrupted; it may or may not have taken effect`, and
  `sigma: resumed ok` follows. `drive.ts r rpc conversation/list` shows the parent
  `answered` with `"said": "resumed ok"` and the subagent `interrupted`;
  `drive.ts r watch <parent>` shows the cut-off Agent call's `pi.tool-result`
  `interrupted; it may or may not have taken effect`, and one `sigma.run_end`
  with `"outcome": "answered"`; `drive.ts r watch <subagent>` ends with one
  `sigma.run_end` with `"outcome": "interrupted"`. A fresh
  `drive.ts r timeline <parent>` shows the same rows. A
  model may word a reply differently: judge the states, not the wording.
