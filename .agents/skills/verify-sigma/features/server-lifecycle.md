# Server lifecycle

One server serves a home, shared by every client. The first client to need it
starts it, clients starting at the same moment share it, a second server for
the same home refuses to start, and the server exits 30 s after its last
watch closes, its last run settles and its last live Claude Code process
closes. `sigma serve --restart` replaces a
running server once its runs settle.

## Sub-features

- `server-on-demand` starts a server for the first `exec` or `ephemeral`.
- `server-shared` lets clients that start together share one server.
- `server-refuse` makes `sigma serve` refuse a home that already has a server.
- `server-idle-exit` exits the server 30 s after its last watch closes,
  its last run settles and its last live Claude Code process closes, which
  is 30 minutes after that conversation's last run (`claude-idle-release` in
  [Claude](./claude.md)). A run that waits for a person's approval does not
  keep it up: the next server asks again. A sign-in or an install that runs
  does, until it ends, since neither survives a restart: a sign-in ends
  `cancelled` once every connection that started it has closed. A command
  sigma started in the background keeps it up until the command ends
  (`job-command` in [Tools](./tools.md)); `server/stop` does not wait for
  one, and the next server reads it cut off.
- `server-cannot-start` shows a waiting client why the home's server refuses
  to start, such as a `config.toml` that does not read, once on `exec`'s
  stderr. The client starts the next server a second after each refusal, and
  carries on once one starts.
- `server-stop` stops it on `server/stop` once its runs settle, closing its
  live Claude Code processes at once. It does not wait for a person: a call
  waiting for approval, in a conversation or a worker, and the work waiting
  on that call stay committed, and the next server asks again, as after a
  crash. A call Claude Code runs beside one that waits for approval is not
  waiting for a person: the stop waits for it to end, and no longer once
  only the person is left. A Claude Code subagent whose call waits for
  approval holds neither its parent's run nor the stop.
- `server-restart` replaces the running server with `sigma serve --restart`
  once its runs settle. A server a client starts meanwhile gives way to it,
  even one that was already waiting for the old server's home.

## How to get to it

### People

- Run `sigma exec` or `sigma ephemeral` with no server running.
- Run `sigma serve`.
- Run `sigma serve --restart` to replace the running server once its runs settle.

### Agents

- Call `server/stop`.

### Triggers

- The home has no open `conversation/watch`, `status/watch` or `auth/watch` stream, no running run and no live Claude Code process for 30 s. A connection making only single calls does not keep the server alive.

## Driving it with drive.ts

Preconditions:

- A fresh run with no script, `drive.ts r up`, which also gives the run a
  signed-in fake Claude; `Restart waits for runs` adds the script it names.

- **On demand.** Run `drive.ts r doctor`: `server none running`. Run
  `drive.ts r sigma exec hi`, then `drive.ts r doctor`: a server pid running
  this checkout's `main.ts serve`.
- **Refuse.** Run `drive.ts r sigma serve`. The saved output shows `--- exit 75`
  about a second later (a starting server waits up to 1 s for a moment's
  contention on the home lock to pass), and stderr says
  `another server already serves /tmp/sigma-verify/r/home`.
- **Shared.** In a fresh run, start eight at once:
  `for i in 1 2 3 4 5 6 7 8; do drive.ts r sigma exec "client $i" & done; wait`.
  The run's evidence holds eight `NNN-sigma.txt` files, each with its own
  `You said: client <i>` and `--- exit 0`, and `doctor` shows one server.
- **Idle exit.** Run `drive.ts r sigma exec hi`; the `steps.log` line
  `saved ...-sigma.txt` is when the last client left. Run `drive.ts r doctor`
  once a second until it shows `none running`, and read the time from
  `date`. The server was gone 30 s to 31 s after that line; less than 30 s is
  a finding. With a client connected the server stays: `drive.ts r serve`,
  `drive.ts r client`, wait 40 s, and `doctor` still shows the server.
  After `drive.ts r client-stop`, it is gone 30 s later.
- **Stop.** Run `drive.ts r serve`, then
  `drive.ts r rpc server/stop`, then `drive.ts r doctor`: `none running`.
  The call answers with a `null` result before the server ends.
- **Stop with an approval waiting** (`drive.ts r up --script` with
  `[{"text": "checking", "tool": {"name": "bash", "input": {"command": "echo approved"}}}, {"text": "all done"}]`).
  Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "check", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say check 'check it'` and
  `drive.ts r timeline check --until waiting`: `── waiting` over
  `approval <approval>: allow bash(echo approved)?`. Run
  `drive.ts r rpc server/stop`: a `null` result at once, and `doctor`
  shows `none running`. Run `drive.ts r serve`, `drive.ts r client` and
  `drive.ts r timeline check --until waiting`: the same approval id asks
  again. `drive.ts r allow check` runs it, and the call reads
  `done · allowed by ada` over `approved`; the new server's script starts over, so
  the next step asks again under a new id. A worker's call behaves the same
  (the `Spawn, approve, answer` script in [Workers](./workers.md) without
  its `wait_worker` step, whose wait would hold the stop until it times
  out): once allowed after the restart, the worker's answer reaches its
  parent as `/root/<name> (worker): <answer>`. With the approval waiting
  and no client, the server also exits 30 s after its client leaves.
- **Stop while Claude Code runs one call and asks about another**
  (`drive.ts r up --real-claude`). Make a pipe with
  `mkfifo /tmp/sigma-verify/r/work/pipe` and write
  `/tmp/sigma-together.txt`. Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "mix", "cwd": "/tmp/sigma-verify/r/work", "provider": "claude", "author": {"id": "ada", "name": "ada"}}' --timeout 60000`,
  `drive.ts r say mix 'Make these two tool calls together in one response: the Bash tool with the command \`cat pipe\`, and the Read tool on /tmp/sigma-together.txt. Then reply with exactly: both done'`and`drive.ts r timeline mix --until waiting --unfolded --timeout 120000`:
`Bash(cat pipe) · running`over`Read(/tmp/sigma-together.txt) · waiting`.
Start `drive.ts r rpc server/stop --timeout 120000`in the background:
it does not answer, and`doctor`still shows the server. Write`piped`to the pipe: the stop answers`null`within a second, and`doctor`shows`none running`, though the read still waits. On the
next server, `timeline mix --until waiting --unfolded`shows`Bash(cat pipe) · done`over`piped`, the read `failed`as`interrupted`, and Claude Code asking about the read again.
- **Stop with a live Claude Code process** (`drive.ts r up --fake-claude text`).
  Run `drive.ts r sigma exec --provider claude 'Reply with exactly: fixture text ok'`:
  stdout `fixture text ok`, and `drive.ts r doctor` still shows the server
  past 30 s, since the process is live. Run `drive.ts r rpc server/stop`:
  `doctor` shows `none running`, and
  `/tmp/sigma-verify/r/evidence/fake-claude/log.ndjson` ends with
  a `{"spawn":0,"exited":...}` line.
- **Restart.** Run `drive.ts r serve` and note the pid, then
  `drive.ts r sigma serve --restart &`. `sigma` runs the new server in the
  foreground, so the command keeps going. Run `drive.ts r doctor` until the
  server pid is a different one (it may show `none running` for an instant), whose command line ends in
  `main.ts serve --restart`. Then stop it with
  `drive.ts r rpc server/stop`; the `--restart` command ends with exit 0 and
  stderr `sigma 0.1.0 serving /tmp/sigma-verify/r/home`.
- **Restart under a client.** Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"cwd":"/tmp","author":{"id":"ada","name":"ada"},"id":"talk"}'`,
  `drive.ts r say talk one` and `drive.ts r timeline talk --until idle`:
  `sigma: You said: one`. Run `drive.ts r serve --restart`, then
  `drive.ts r say talk two` and
  `drive.ts r timeline talk --until idle --save restarted.timeline.txt`:
  `ada: two`, `sigma: You said: two` over `── idle`, from the new server.
  Repeat `drive.ts r serve --restart`, adding `--read-only` every other
  time: each prints `serving`, and
  `drive.ts r rpc initialize '{"client": "drive", "version": "0", "protocol": 7}'`
  answers `"readOnly": true` or `false` to match. Under `--read-only`,
  `drive.ts r say talk three` exits 1 with
  `conversation/submit was refused: the server opened /tmp/sigma-verify/r/home read-only, so it changes nothing; …`
  and `timeline talk` still shows both answers; back on a writable server,
  `say talk four` is answered. Each `drive.ts` command is a client that
  connects once, so this shows what each new server serves, not one client
  that keeps watching across the restarts; the `client` window ends with the
  server it watched.
- **Cannot start.** In a run whose script's answer has `"delayMs": 300`, run
  `drive.ts r serve`, then `drive.ts r sigma exec count &`. A second later,
  write `[providers.claude` to `/tmp/sigma-verify/r/home/config.toml` and run
  `drive.ts r kill-server`. Count `TOML Parse error` lines in the home's
  `sigma.log` twice, 5 s apart: about four more, one start a second. Delete
  `config.toml`: the `exec` prints the answer and exits 0, and its saved
  output's stderr has `sigma's server cannot start: .../config.toml: TOML Parse error ...`
  once.
- **Restart waits for runs.** In a run whose script is
  `[{"text": "one two three four five six seven eight", "delayMs": 300}]`,
  run `drive.ts r serve`, then `drive.ts r sigma exec count &` and, a second
  later, `drive.ts r sigma serve --restart &`. The `exec` prints
  `one two three four five six seven eight` and exits 0, and `doctor` then
  shows a new server pid whose command ends in `main.ts serve --restart`: the
  old server let the run answer first, and the client was not left waiting.

## Contexts

- **Running work.** `serve --restart` and `server/stop` wait for runs to settle, except for work that waits for a person's approval, even an approval asked after the stop arrived. A parent's `wait_worker` on a worker that waits for approval is not such work: it holds the stop until the wait times out, 30 s by default and at most an hour. The server prints `sigma stopping once its runs settle` on stderr each time `server/stop` reaches it; `serve --restart` sends one on every attempt, so the line can repeat.
- **Open clients.** A stop ends every open call and watch the way a lost connection does, so a waiting `sigma exec` watches the next server. A client that loses its server starts one, and while `serve --restart` replaces the server, the one the client started gives way (`another server already serves` in the home's `sigma.log`), so the restart always becomes the home's server. A server that took the home just before the restart and does not answer yet is stopped once it answers: the restart prints `waiting for the server that holds <home> to stop`, stops again on each attempt at the home, and gives up with `another server already serves` 30 s after its last stop reached a server, or after its start when none answered.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- server-idle-exit: the server exits once no client is connected and nothing is running
- server-idle-exit: a submission's run keeps the server up after its client leaves, past the idle grace
- server-idle-exit, child-tools: a subagent's work keeps the server up after its client leaves, past the idle grace
- server-idle-exit, job-command: a command sigma started in the background keeps the server up after its client leaves, past the idle grace, until it ends
- server-stop, child-tools: stopping the server lets a working subagent finish and report first
- server-stop: stopping the server answers the caller, then the server exits
- server-stop: stopping the server while sigma answers lets the answer finish first
- server-stop, approval-restart: stopping the server while a call waits for approval does not wait for a person, and the next server asks again
- server-stop, worker-approve: stopping the server while a worker's call waits for approval does not wait for a person, and the next server asks again
- server-stop: stopping the server while sigma answers lets the answer finish, and a call it then asks about does not hold the stop
- server-stop, worker-answer: stopping the server while a worker's answer waits for its parent's run, which waits for approval, does not wait for a person
- server-idle-exit, approval-ask: a call waiting for approval does not keep the server up once its client leaves
- server-idle-exit, approval-restart: a call allowed after a restart keeps the server up until its run settles, though its client left

Provider, `packages/sigma/test/claude.test.ts`:

- server-idle-exit, claude-idle-release: a live Claude Code process keeps the server up after its client leaves, until the process closes
- server-stop, claude-live: stopping the server closes its live Claude Code processes at once
- server-stop: stopping the server while Claude Code's only call waits for approval does not wait for a person
- server-stop: stopping the server while Claude Code runs one call and asks about another waits for the running call, then not for the person
- server-stop, subagent-claude: stopping the server while a Claude Code subagent's call waits for approval does not wait for a person
- server-stop, target-remote-hands: stopping the server while a remote conversation's call waits for approval does not wait for a person

Provider, `packages/sigma/test/providers.test.ts` and `agy-install.test.ts`:

- server-idle-exit, signin-browser: a sign-in keeps the server up past the idle grace while the connection that started it stays open, though no client watches, until it ends
- signin-abandoned, server-idle-exit: a sign-in ends cancelled for every client once the connections that started it have all closed, and lets the server exit
- server-idle-exit, agy-install: an install keeps the server up after its client leaves, past the idle grace, until it ends

Stack, `packages/sigma/test/stack.test.ts`:

- server-stop: sigma serve answers server/stop, then exits 0
- server-stop: sigma serve stopped while a call waits for approval exits 0 without waiting for a person
- mode-print, answer-exec, server-on-demand: sigma exec starts a server, prints the answer and exits 0
- ephemeral-cli, server-on-demand: sigma ephemeral starts a server, prints the answer, and leaves no conversation
- server-restart: sigma serve --restart replaces the running server once its run settles
- server-restart: sigma exec waiting on a run that serve --restart lets finish prints the answer and exits 0
- server-restart: a server that starts while serve --restart replaces the old one gives way, though it waited on the old one's lock
- server-restart: sigma serve --restart replaces a server that took the home but answered only after the restart began
- server-shared: clients starting at the same moment share one server
- server-refuse: a second server for the same home refuses to start, and says which home
- server-cannot-start: each sigma exec whose server cannot come back says why once, and finishes once a server starts
- server-cannot-start: a sigma exec waiting for a server that refuses its config starts one at most once a second, and finishes once one starts

## Gotchas

- A server started with `drive.ts r serve` also exits 30 s after it goes idle.
  Start it just before the journey needs it. A Claude run keeps it up for
  30 minutes: stop it with `drive.ts r rpc server/stop`.
- The idle exit is the one journey that waits on time; give `doctor` 40 s.
- `rpc server/stop` with a run still working waits for it, so the call times
  out after 5 s; start the stop once the run has ended.
- Run `sigma serve --restart &` in the shell, not in a tmux window; kill it
  by the pid `doctor` prints, or `rpc server/stop`.
