# Tool calls and approvals

Sigma works with tools: `read`, `grep` and `glob` run at once, while `write`,
`edit`, `apply_patch` and `bash` change things and wait for a person to allow
them. A client's timeline reads each call as `▸ tool(subject)`, and a call
that waits as an approval in the conversation's state; any client answers it
with `approval/resolve`, and the first answer counts. `sigma exec` cannot ask, so it denies those calls unless the
conversation was started with `--auto`, which runs every call without asking.

## Sub-features

- `tool-grep-lines` `grep` reports only the lines a file has, whatever its line endings.
- `tool-read-only` runs a read-only call without asking and shows its output.
- `approval-ask` shows a call that waits as `· waiting · approval <id>`, and the
  conversation as `── waiting` over `approval <id>: allow <call>?`, to every
  client.
- `approval-wire` answers with `approval/resolve`; a second answer is not
  accepted.
- `approval-exec-deny` makes `exec` deny the call and say how to allow it.
- `approval-auto` runs calls without asking in a conversation started with
  `--auto` from `exec`, or with `"approvals": "auto"` from `conversation/start`.
- `approval-interrupt` expires a waiting approval when the run is
  interrupted.
- `approval-restart` keeps a call waiting for approval across a restart or a
  `server/stop`, which does not wait for it, and asks again after it; an
  answer then runs the call.
- `tool-output-live` shows a command's output as it prints, under its call
  while the conversation is `── working`, then commits it whole with the result.
- `tool-root-env` runs every command with `SIGMA_ROOT_CONVERSATION` set to the
  id of its tree's root: the conversation people started (as its client chose
  it at `conversation/start`, or its number) for that conversation and its
  hosted subagents, and the worker's own id for a worker and its hosted
  subagents.

## How to get to it

### People

- Run `sigma exec '<prompt>'`, which denies the calls that would ask, or
  `sigma exec --auto '<prompt>'`, which runs them without asking.

### Agents

- Run `sigma exec '<prompt>'` without `--auto`, or `sigma exec --auto '<prompt>'`.
- Watch for a request in the view's `sigma.approvals` document, then call `approval/resolve` with its id; or `conversation/start` with `"approvals": "auto"`.

## Driving it with drive.ts

Preconditions:

- Every run here is `drive.ts r up --script <file>` and nothing else: Claude
  is the signed-in fake that plays `models`, and the model is the script.
- A run whose script is
  `[{"text": "checking", "tool": {"name": "bash", "input": {"command": "echo approved"}}}, {"text": "all done"}]`;
  for `tool-read-only`, a run whose script is
  `[{"text": "reading", "tool": {"name": "read", "input": {"path": "/etc/hosts"}}}, {"text": "read it"}]`.
  Start a fresh run for each journey: the script's steps are used up in
  order.

- **Ask.** Run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "check", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say check 'check it'` and
  `drive.ts r timeline check --until waiting --save asking.timeline.txt`:
  `sigma: checking`, `▸ bash(echo approved) · waiting · approval <approval>`,
  then `── waiting` over `approval <approval>: allow bash(echo approved)?`.
  `drive.ts r watch check --save asking` shows the request in
  `docs.sigma.approvals.requests`, keyed by its approval id, with
  `"tool": "bash"`.
- **Allow.** After **Ask**, run `drive.ts r allow check`, which prints
  `allowed approval <approval>: bash(echo approved)`, then
  `drive.ts r timeline check --until idle --unfolded --save allowed.timeline.txt`:
  `▸ bash(echo approved) · done · allowed by ada` over `approved`, then
  `sigma: all done` and `── idle`. Without `--unfolded` the ended run's
  work reads `▸ worked: 1 execute · entries <from>-<to>`.
- **Deny.** In a fresh run, ask as in **Ask**, then `drive.ts r deny check`,
  which prints `denied approval <approval>: bash(echo approved)`, and
  `drive.ts r timeline check --until idle --unfolded --save denied.timeline.txt`:
  `▸ bash(echo approved) · denied · denied by ada` over
  `denied by ada: the person did not allow this call`, with no `<harness>`
  line, then `sigma: all done`. `drive.ts r watch check --save denied` shows a
  `sigma.approval` entry with `"allow": false`, and a `pi.tool-result`
  whose text is
  `<harness>\n[error] denied by ada: the person did not allow this call\n</harness>`
  with `"isError": true`.
- **Read-only.** In the `read` run, run `drive.ts r sigma exec 'read it'`.
  Exit 0, stdout `reading` and `read it`, stderr `› read(/etc/hosts)` and
  no denial.
- **Exec denies.** Run `drive.ts r sigma exec 'check it'`. Exit 0, stdout
  `checking` and `all done`, stderr `› bash(echo approved)` and
  `denied bash(echo approved): exec cannot ask, pass --auto to allow calls`.
- **Auto.** In a fresh run, run `drive.ts r sigma exec --auto 'check it'`:
  stderr `› bash(echo approved)` with no denial, and `watch <id>` shows a
  `pi.tool-result` with `approved` and no `sigma.approval` entry;
  `rpc conversation/list` shows `"approvals": "auto"`. In another fresh run, run `drive.ts r serve`,
  `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "check", "cwd": "/tmp", "approvals": "auto", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say check 'check it'` and
  `drive.ts r timeline check --until idle --unfolded --save auto.timeline.txt`:
  `▸ bash(echo approved) · done` over `approved`, with no answer on the call,
  then `sigma: all done` and `── idle` with `auto` in its line.
- **Root conversation.** In a fresh run whose script is
  `[{"tool": {"name": "bash", "input": {"command": "echo root=$SIGMA_ROOT_CONVERSATION"}}}, {"text": "all done"}]`,
  run `drive.ts r sigma exec --auto --conversation 1e647688-9113-4df0-8e6c-b3d89966c4ed 'which conversation?'`,
  then `drive.ts r watch 1e647688-9113-4df0-8e6c-b3d89966c4ed --save root-env`:
  the `pi.tool-result` is `root=1e647688-9113-4df0-8e6c-b3d89966c4ed`, the id
  the client chose, not the `number` `rpc conversation/list` shows. Without
  `--conversation`, it is that number. A hosted subagent's commands get its tree
  root's id; a worker starts its own tree and gets its own id, in
  [Workers](./workers.md).
- **Output streams live.** In a fresh run whose script is

  ```json
  [
    {
      "text": "counting",
      "tool": { "name": "bash", "input": { "command": "for i in 1 2 3; do echo tick $i; sleep 1; done" } }
    },
    { "text": "counted" }
  ]
  ```

  run `drive.ts r serve`, `drive.ts r client`,
  `drive.ts r rpc conversation/start '{"id": "count", "cwd": "/tmp", "approvals": "auto", "author": {"id": "ada", "name": "ada"}}'`,
  `drive.ts r say count count` and
  `drive.ts r timeline count --until working --save streaming.timeline.txt`:
  under `sigma: counting`,
  `▸ bash(for i in 1 2 3; do echo tick $i; sleep 1; done) · running` over
  the ticks printed so far, such as `tick 1` and `tick 2`, then
  `── working`, and no `counted` yet. Then
  `drive.ts r timeline count --until idle --unfolded --save streamed.timeline.txt`:
  the call reads `done` over `tick 1`, `tick 2` and `tick 3`, then
  `sigma: counted` and `── idle`. Over the wire, in a fresh run,
  `drive.ts r serve`,
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp", "approvals": "auto"}'` and
  `drive.ts r watch <id> --submit count --until run_end --save stream`:
  changes about a second apart grow the running call's `output` in
  `docs.pi.live.tools` by `tick 1\n`, `tick 2\n` and `tick 3\n`, before the
  `pi.tool-result` `tick 1\ntick 2\ntick 3\n`.

- **Wire.** In a fresh run, run `drive.ts r serve`, start a conversation with
  `rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`, and run
  `drive.ts r watch <id> --submit 'check it' --until run_end --timeout 30000 --save wire &`.
  Once its output shows a request in `docs.sigma.approvals.requests`, take
  its key, the approval id, and run
  `drive.ts r rpc approval/resolve '{"conversation": "<id>", "approval": "<approval>", "author": {"id": "bo", "name": "bo"}, "allow": true}'`:
  `"accepted": true`. The same call again with `"author": {"id": "cy", "name": "cy"}` and
  `"allow": false` answers `"accepted": false`; sent at the same moment, one
  of the two is accepted. The watch shows one `sigma.approval` entry with
  `"allow": true`, a `pi.tool-result` with `approved`, and a `sigma.run_end`
  `answered`.
- **Interrupt while asking.** In a fresh run, ask as in **Ask**, then
  `drive.ts r interrupt check`, which answers `{"withdrawn":[]}`, and
  `drive.ts r timeline check --until idle --unfolded --save interrupted.timeline.txt`:
  no approval line under `── idle`, `▸ bash(echo approved) · failed` over
  `Tool bash was aborted` and no `approved`, so the command never ran, then
  `◆ ada interrupted` and `✗ interrupted: aborted`.
  `drive.ts r rpc approval/resolve '{"conversation": "check", "approval": "<approval>", "author": {"id": "ada", "name": "ada"}, "allow": true}'`
  on that approval afterwards answers `"accepted": false`.

## Contexts

- **Second client.** Any client can answer, and the first answer counts.
- **Provider.** On Claude, Sigma asks before the calls Claude Code would ask about.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- approval-wire: two clients answer one approval at once and the first answer counts
- approval-wire: a denied call is reported to the model as denied and does not run, and an unknown approval is refused by name
- tool-read-only, approval-auto: reading calls and conversations started with auto approvals run without asking
- child-tools, approval-auto: a subagent of a conversation that runs calls without asking does not ask either
- worker-root-env, tool-root-env, mcp-start: a worker's bash and MCP calls name the worker as root, while its parent's name the parent by the id its client chose
- approval-restart, status-snapshot: a call waiting for approval across a restart asks again after it, and runs once allowed
- server-stop, approval-restart: stopping the server while a call waits for approval does not wait for a person, and the next server asks again
- server-idle-exit, approval-ask: a call waiting for approval does not keep the server up once its client leaves
- server-idle-exit, approval-restart: a call allowed after a restart keeps the server up until its run settles, though its client left
- approval-ask: a call that changes things waits for a person, and every client sees what it asks and that the tree waits
- tool-output-live: a running command's output streams live and ends as its result
- tool-output-live: a command's output keeps characters split across reads and between streams whole
- tool-output-live: a verbose command's live output stays a bounded tail
- tool-output-live: output a background process writes after its call ends never reaches the conversation
- tool-grep-lines: grep reports only the lines a file has, whatever its line endings
- approval-interrupt: interrupting while sigma waits for an answer withdraws the question

Wire, `packages/sigma/test/timeline.test.ts`:

- approval-ask, approval-wire: a denied call reads as denied by the person, with the denial as its output and no harness tags, and the run goes on
- codemode-nested-policy, approval-ask: a client reads the command of a script's call that waits for a person, and allowing it lets the script go on

Stack, `packages/sigma/test/stack.test.ts`:

- approval-exec-deny: sigma exec shows its calls and, without --auto, denies the ones that would change things

## Gotchas

- `drive.ts r sigma exec` runs in the checkout, so its conversation's calls
  run there. Script only calls that change nothing, such as `echo`, or start
  the conversation over the wire with another `cwd`.
- A script step with a `tool` calls it and the same run goes on to the next
  step; a step without one ends the run.
- `drive.ts r allow` and `deny` answer the conversation's oldest waiting
  approval.
