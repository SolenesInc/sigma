# Gemini

A conversation started with `--provider agy` is answered by Antigravity's CLI,
`agy`, over the Agent Client Protocol (`agy acp`), with `agy`'s own tools and
session and the person's own `agy` sign-in. Its models are the ones `agy`
lists, Gemini's and others, with the thinking levels `agy` lists. Sigma shows
`agy`'s calls as the conversation's call rows, asks a person before every call
`agy` asks about, with the command in the approval, records a denial as the
call's result and ends the run there, takes a steer into the running turn,
stops a turn on an interrupt, and counts what each turn spent. A conversation's `agy` process stays
for its next run; a new one, as after a server restart, loads `agy`'s session
and is told only what it missed. A command `agy` runs on after its turn ends
is a job: the run ends with Gemini's holding message, and the command's end
shows as a report that wakes the conversation into a run nobody prompted, in
which Gemini answers about it. Sigma offers `agy` its worker tools over MCP
(`worker-gemini-parent` in [Workers](./workers.md)), never changes `agy`'s
permission mode, and does not sign in to Google. With no `agy` on PATH, sigma
downloads Google's for the machine on `install/start`, checks it against the
sha512 Google's manifest names, and runs it from the home's `runtime/agy`; an
`agy` on PATH always wins, and agy updates itself in place, so sigma never
downloads over one that is there.

## Sub-features

- `provider-agy` the built-in provider `agy`, and `driver = "agy"` instances in `config.toml` with their own `binary`, `env` and `args`.
- `gemini-answer` streams Gemini's answer through `agy` and commits it, with the turn's tokens in `pi.usage`.
- `gemini-approval` turns `agy`'s permission request into an approval naming the command, `approval <n>: allow run_command(<command>)?`; allowing it lets it run.
- `gemini-deny` a denial is recorded, by whom, as the call's result, and the run ends with no answer.
- `gemini-steer` a steer sent while Gemini works reaches `agy` in the same turn and run.
- `gemini-interrupt` an interrupt cancels `agy`'s turn; the same process takes the next prompt.
- `gemini-resume` a new `agy` process, as after a server restart, loads the session and sets the model and level again.
- `gemini-job` a command still running when `agy`'s turn ends is a job; its end is a report and Gemini's answer comes in a wake run.
- `gemini-wake` `agy` continuing on its own, as for its own subagent's answer, wakes the conversation with "agy continued on its own".
- `gemini-health` `providers/list` says whether `agy` is signed in, its version, and its models and levels, asking Gemini nothing.
- `gemini-remote` a conversation on a target other than `local` is refused on `agy`, saying why.
- `agy-not-installed` `providers/list` shows `agy` `not_installed` with `"canInstall": true` when no agy is on its PATH or in the home's `runtime/agy`; a provider whose `binary` is missing is `not_installed` with nothing to install, and `install/start` refuses it, and `script`, with `CannotInstall`. A run with no agy to start fails saying `agy is not installed`.
- `agy-install` `install/start` downloads Google's agy for this machine, checks its sha512 and keeps it in the home's `runtime/agy`, where it runs when PATH has none; `install/watch` shows every connection `downloading` with the `fraction` that has arrived, `verifying`, then `succeeded` with the version, and the provider is then `signed_out` or `ready`.
- `agy-install-path` an agy on PATH wins: nothing to install, and `install/start` succeeds without a download.
- `agy-install-cancel` `install/cancel` from any connection ends a download `cancelled` and leaves no program; once the install is `verifying`, it runs to its end and the cancel answers `{"accepted": false}`.
- `agy-install-checksum` a download that does not match its sha512 fails, saying so, and leaves no program.
- `agy-install-restart` an install the server stopped during is `failed` for every connection of the next server, and left no program. A running install keeps the server up with no client left (`server-idle-exit`).
- `agy-install-remove` `providers/list` says `"canRemove": true` while the home holds the agy sigma installed; `install/remove` deletes the home's `runtime/agy` and answers agy `not_installed` again, never touching an agy on PATH. It succeeds with nothing to remove, and is refused with `CannotInstall` while an install runs and for a provider sigma installs nothing for.

## How to get to it

### People

- Run `sigma exec --provider agy '<prompt>'`, with `--model` and `--effort` to choose the model and thinking level, and `--auto` to allow calls.

### Agents

- Run `sigma exec --provider agy '<prompt>'`, with `--auto` to allow calls.
- Call `conversation/start` with `"provider": "agy"`.
- Switch a conversation with `conversation/select_model`.
- Install agy with `install/start` `{"provider": "agy"}`, follow it with
  `install/watch`, stop it with `install/cancel`, and remove it with
  `install/remove`.

### Triggers

- A command `agy` ran in the background that ends while the conversation is
  idle starts a wake run (`gemini-job`); so does `agy` speaking on its own,
  as when its own subagent answers (`gemini-wake`).

## Driving it with drive.ts

Preconditions:

- Each journey is its own fresh run, `drive.ts r up --fake-agy <fixture>`
  with the fixture it names, and `drive.ts r down` after it. The fake plays
  one recorded `agy` process per spawn. Without `--fake-agy` or `--real-agy`,
  `agy` is the fake answering only the probe (`models`).
- Every conversation names `--provider agy --model gemini-4-hydrogen --effort low`
  on `sigma exec`, or, for a journey of several steps, starts after
  `drive.ts r serve` and `drive.ts r client` with
  `drive.ts r rpc conversation/start '{"cwd": "/tmp", "author": {"id": "ada", "name": "ada"}, "provider": "agy", "model": "gemini-4-hydrogen", "effort": "low"}'`,
  which names the conversation `<id>`; `--auto` adds `"approvals": "auto"`.
  Send the prompts exactly as written: they are what the recording's user
  typed.
- What sigma sent `agy` is in `evidence/fake-agy/log.ndjson`.

Steps:

- **Answer** (`gemini-answer`), fixture `text`:
  `drive.ts r sigma exec --provider agy --model gemini-4-hydrogen --effort low 'Reply with exactly: fixture text ok'`:
  stdout `fixture text ok`. `drive.ts r rpc conversation/list` names the
  conversation; `drive.ts r watch <id> --since 0` shows `pi.usage` with
  `agy/gemini-4-hydrogen` `input` 9601.
- **Allow** (`gemini-approval`), fixture `approval_allowed`: start the
  conversation, then
  ``drive.ts r say <id> 'Run the shell command `touch allowed.txt`, then reply with exactly: touched'``
  and `drive.ts r timeline <id> --until waiting --save asking.timeline.txt`:
  `▸ run_command(touch allowed.txt) · waiting` and
  `approval <n>: allow run_command(touch allowed.txt)?`. `drive.ts r allow <id>`,
  then `drive.ts r timeline <id> --until idle --unfolded --save allowed.timeline.txt`:
  `▸ run_command(touch allowed.txt) · done · allowed by ada` and
  `sigma: touched`.
- **Deny** (`gemini-deny`), fixture `approval_denied`: as Allow with
  `denied.txt`, then `drive.ts r deny <id>` and
  `drive.ts r timeline <id> --until idle --unfolded --save denied.timeline.txt`:
  `▸ run_command(touch denied.txt) · denied · denied by ada` and no answer
  after it.
- **Steer** (`gemini-steer`), fixture `steer`: as Allow with
  ``'Run the shell command `touch steered.txt`, then reply with exactly: done'``;
  at `drive.ts r timeline <id> --until waiting`, run
  `drive.ts r say <id> 'Also end your reply with the word BANANA.' --steer`
  and `drive.ts r timeline <id> --save steering.timeline.txt`: under
  `── waiting`, `steer <n> by ada: Also end your reply with the word BANANA.`
  `drive.ts r allow <id>` and
  `drive.ts r timeline <id> --until idle --save steered.timeline.txt`: the
  steer as `ada: Also end your reply with the word BANANA.`, then one answer,
  `sigma: done` and `BANANA`; `drive.ts r watch <id>` shows one
  `sigma.run_end`.
- **Interrupt** (`gemini-interrupt`), fixture `interrupt`:
  `drive.ts r say <id> 'Write a 600-word essay about rivers.'`,
  `drive.ts r timeline <id> --until working`, which shows the essay
  streaming, then `drive.ts r interrupt <id>` and
  `drive.ts r timeline <id> --until idle --save interrupted.timeline.txt`:
  `◆ ada interrupted`, the essay cut short, and `✗ interrupted: aborted`.
  `drive.ts r say <id> 'Reply with exactly: after the stop'` and
  `drive.ts r timeline <id> --until idle --save after.timeline.txt`:
  `sigma: after the stop`. The log shows one spawn and a `session/cancel`.
- **Interrupt a wake during a command** (`gemini-wake`, `gemini-interrupt`),
  fixture `wake_command_cancelled`. Send the prompt in the fixture with
  ``drive.ts r say <id> 'Start `sleep 15; echo first-marker` and `sleep 45; echo concurrent-marker` independently. When the first finishes, run `sleep 30; echo second-marker`.'``,
  and `drive.ts r allow <id> --timeout 30000` twice, for the two calls agy
  asks about. `drive.ts r timeline <id> --save running.timeline.txt`:
  `sleep 15; echo first-marker (job, done)` with `first-marker`,
  `▸ run_command(sleep 30; echo second-marker) · running · allowed by ada`,
  and `── working` over `job command: Concurrent background command`. While
  the second command runs, `drive.ts r interrupt <id>` and
  `drive.ts r timeline <id> --until idle --timeout 30000 --save interrupted.timeline.txt`:
  `◆ ada interrupted` and `✗ interrupted: aborted`. Send
  `drive.ts r say <id> 'Reply with exactly: recovered'` and
  `drive.ts r timeline <id> --until idle --timeout 30000 --save recovered.timeline.txt`:
  `Concurrent background command (job, done)` with `concurrent-marker`, and
  `sigma: recovered`. `drive.ts r watch <id>` shows two `hosted.report`
  entries and three `sigma.run_end` (answered, interrupted, answered).
- **Resume** (`gemini-resume`), fixture `restart`:
  `drive.ts r sigma exec --provider agy --model gemini-4-hydrogen --effort low 'Remember the word PLUM. Reply with exactly: noted'`,
  `drive.ts r rpc server/stop`, then
  `drive.ts r sigma exec --conversation <id> 'Which word did I ask you to remember? Reply with that word only.'`:
  stdout `PLUM`; the log's second spawn sent `session/load` with the first
  session's id.
- **Job and wake** (`gemini-job`), fixture `background_wake`, `--auto`:
  ``drive.ts r say <id> 'Run the shell command `sleep 30; echo bg-marker` and tell me what it printed.'``
  and `drive.ts r timeline <id> --until idle --timeout 60000 --save woke.timeline.txt`:
  Gemini's holding message, the job's row
  `sleep 30; echo bg-marker (job, done)` with `bg-marker`, then an answer
  naming `bg-marker`. The fake reports the job at once, so the second run
  has ended by the first `idle`. `drive.ts r watch <id>` shows the first
  `sigma.run_end`, then a `hosted.report` for the command and the answer in
  a second run. The command's call shows only as finished work, never its
  job's state (G5).
- **Continued on its own** (`gemini-wake`), fixture `subagent_wake`,
  `--auto`: `drive.ts r say <id> 'Use your invoke_subagent tool to start one subagent whose task is: reply with the single word plum. Do not wait for its answer; reply with exactly: started'` and
  `drive.ts r timeline <id> --until idle --timeout 60000 --save continued.timeline.txt`:
  `sigma: started`, the report `background (job): agy continued on its own.`,
  and a second answer naming `plum`; `drive.ts r watch <id>` shows two
  `sigma.run_end`.
- **Health** (`gemini-health`): `drive.ts r serve`,
  `drive.ts r rpc providers/list '{}' --timeout 60000`: `agy` is `ready`,
  version `1.5.13`, its models with levels `low` to `xhigh`.
- **Remote** (`gemini-remote`): with a `target_connector` (see
  [Targets](./targets.md)), `conversation/start` with `"provider": "agy"` and
  a `target`, then a prompt: the run ends failed, saying agy runs only on the
  server's machine.

Installing agy downloads Google's real agy, about 104 MB, so each recipe
needs network access to Google and its own fresh run made with
`drive.ts r up --download-agy`, whose server has no agy on PATH. Run
`drive.ts r serve` and `drive.ts r client` first.

- **Not installed** (`agy-not-installed`):
  `drive.ts r rpc providers/list '{}' --timeout 60000`: `agy` has
  `"status": "not_installed"`, `"canInstall": true` and
  `"message": "agy is not installed"`.
- **Install** (`agy-install`): start
  `drive.ts r watch-install --until succeeded --timeout 300000 --save install &`,
  then `drive.ts r rpc install/start '{"provider": "agy"}'`: `downloading`
  and an `install` id. The watch shows `downloading` with `fraction` from
  `0` to `1` by hundredths, `verifying`, then `succeeded` with
  `"message": "agy <version>"` (measured: 8.7 s for 1.5.21 on a 30 MB/s
  link). `ls -l /tmp/sigma-verify/r/home/runtime/agy` holds `antigravity`
  alone, and `/tmp/sigma-verify/r/home/runtime/agy/antigravity --version`
  prints the version. `drive.ts r rpc providers/list '{"refresh": true}' --timeout 60000`:
  `agy` is `signed_out`, or `ready` where this machine's user is signed in
  to agy already, with that version, `"canInstall": false` and
  `"canRemove": true`. Run
  `install/start` again: the watch's next install is `succeeded` with
  `"message": "agy is installed"` at once.
- **Cancel** (`agy-install-cancel`): in another fresh run, start
  `drive.ts r watch-install --until cancelled --timeout 300000 --save cancelled &`,
  run `drive.ts r rpc install/start '{"provider": "agy"}'` and, once the
  watch shows a `fraction`, `drive.ts r rpc install/cancel '{"provider": "agy"}'`:
  `{"accepted": true}`, the watch ends `cancelled`, and
  `ls -A /tmp/sigma-verify/r/home/runtime/agy` is empty.
- **Remove** (`agy-install-remove`): after **Install**,
  `drive.ts r rpc install/remove '{"provider": "agy"}' --timeout 60000`:
  agy's snapshot is `not_installed` with `"canInstall": true` and
  `"canRemove": false`, and `/tmp/sigma-verify/r/home/runtime/agy` is gone.
  With a second `[providers.agy-alt]` configured with `driver = "agy"` before
  starting the server, `providers/list {}` reports both providers as installed
  after **Install** and `not_installed` after **Remove**, without a refresh.

## Contexts

- **Server restart.** A new process loads `agy`'s session (`gemini-resume`).
- **Provider.** `agy` runs its own tools and session, like Claude Code; sigma
  answers its permission requests, reads its Stop hook from a directory
  of its own, and serves it the worker tools over the MCP bridge
  (`worker-gemini-parent`), which a loaded session gets again.
- **Idle.** A job's end while idle wakes the conversation (`gemini-job`).

## Tests

- Provider: `packages/sigma/test/agy.test.ts`, every use case above but the
  installs, over `fixtures/agy`.
- Provider: `packages/sigma/test/agy-install.test.ts`, the `agy-install`
  use cases, against a fake of Google's downloads whose archive's program is
  the fake `agy` (`test/support/agy-downloads.ts`).
- Record new fixtures with `bun packages/sigma/test/support/record-agy-fixtures.ts [journey...]`.

## Gotchas

- `agy` 1.5.13 fires its Stop hook at the end of a turn it began by itself and
  of an ordinary one, but not of a turn ended by a denial or `session/cancel`:
  sigma ends a prompted turn at the prompt's result, and a wake at the hook.
- The Stop hook reaches sigma through a FIFO, not `agy`'s stdout, so it can
  arrive before the updates `agy` wrote ahead of it. The hook holds `agy`, and
  sigma handles the Stop at the answer to a `sigma/place_stop` request (-32601);
  a wake run that never ends points here.
- `usage_update` says only the context's size; a wake turn has no prompt result,
  so what it spent is not counted.
- Interrupting an idle conversation that has a job runs `session/cancel`,
  which in a turn would also cancel the turn.
- `agy`'s own subagents show as plain calls; their late answer is a wake with no
  report. They are not jobs, so a process closed while one works (a server stop,
  the idle release) ends it without a report.
- A turn ended by an interrupt, a denial or an error fires no Stop and no result for
  what agy had in flight; sigma drops what agy says after stopping a wake
  until it is next prompted or a job ends.
- Each health probe opens and closes one `agy` session.
- PATH is the provider's: its `env` in `config.toml` can set one, and that
  PATH decides whether an agy is there. `binary` turns the install off.
- One install runs at a time for every agy provider of a home; they share
  `runtime/agy`, so a second provider's `install/start` after the first
  succeeds at once. Every provider reflects whether its executable exists on the next
  `providers/list` after an install or remove, without an explicit refresh.
- `install/remove` deletes the whole `runtime/agy`, with what agy's own
  updates left there. A conversation's agy process keeps running from a
  removed program until it closes; the next one finds none.

## With a real account

Proves what `agy` does today. Follow the skill's
[Real accounts](../SKILL.md#real-accounts): one run, `drive.ts r up --real-agy`,
which runs the `agy` on your PATH with your own sign-in and settings, in its
default permission mode (a mode your agy settings set would skip the
approval): never `--dangerously-skip-permissions`, never mode `auto` or
`accept-edits`. First `drive.ts r serve` and
`drive.ts r rpc providers/list '{}' --timeout 60000`: `agy` is `ready` with a
version; otherwise stop and report what it shows. Give every wait
`--timeout 120000`.

- **Answer, approval, denial, usage.** `drive.ts r client`, then
  `drive.ts r rpc conversation/start '{"cwd": "/tmp", "author": {"id": "ada", "name": "ada"}, "provider": "agy", "model": "gemini-4-hydrogen", "effort": "low"}'`;
  ``drive.ts r say <id> 'Run the shell command `touch /tmp/sigma-verify/r/touched`, then reply with exactly: touched'``,
  `drive.ts r timeline <id> --until waiting --timeout 120000`: an
  `approval <n>: allow run_command(...)?` line naming the command.
  `drive.ts r allow <id>` and
  `drive.ts r timeline <id> --until idle --timeout 120000 --save allowed.timeline.txt`:
  `allowed by ada` on the call, `sigma: touched`, and the file exists. Send
  the same with `denied`, `drive.ts r deny <id> --timeout 120000` and
  `drive.ts r timeline <id> --until idle --timeout 120000 --save denied.timeline.txt`:
  `denied by ada` on the call and no answer after it.
  `drive.ts r watch <id> --since 0`: `pi.usage` under `agy/gemini-4-hydrogen`.
- **Steer and interrupt.** As in the fake recipes, with real Gemini.
- **Restart.** `drive.ts r kill-server`, then
  `drive.ts r sigma exec --conversation <id> 'Which file did you touch first? Reply with the path only.'`:
  the path; the new `agy` loaded the session.
- **Job and wake.** `--auto`, ``Run the shell command `sleep 30; echo bg-marker` and tell me what it printed.``:
  the first run ends with a holding message; a report and an answer with
  `bg-marker` follow in a second run nobody prompted.
