# Timeline

A client that draws a conversation watches its timeline: rows it can draw as they are, and the conversation's state
beside them. A run reads as the prompt, the calls as they happen, each with what it acts on and how it went, and the
answer; once the run is over, the calls it made in a row are one row and what it said stays.

## Sub-features

- `timeline-rows` a watch opens with the conversation's rows and state, the same for a client that watched the run and one that opens it later
- `timeline-fold` two or more calls a finished run made in a row are one work row, whose range answers them; what the model said stays, and so does a call alone
- `timeline-approval` a call that waits for a person reads as waiting, with the approval to answer it by, then as what was answered
- `timeline-append` text being written grows by the characters added, and its row keeps its place when it is committed
- `timeline-page` a window names the entry before its rows, and the rows before them are read back a run at a time; rows read back to an entry inside a run say how its calls went
- `timeline-thought` what a harness thinks is a row while it thinks, and is in no entry, also when the run is stopped then
- `timeline-slow` a client that reads slowly is not dropped: it skips commits and gets fewer, larger changes
- `timeline-unknown` an unknown conversation and a window that is not one are refused by name
- `timeline-providers` a call reads as the same kind, named by what it acts on, whether Sigma, Claude Code or agy ran it

## How to get to it

### People

None.

### Agents

- `timeline/watch` with `conversation` and an optional `window`: first a `timeline` item, then `change` items whose
  `ops` apply to it. The ops are the view's: `s` sets, `d` deletes, `a` appends text, `p` splices.
- `timeline/rows` with `conversation`: the rows of committed entries. With `from` and `to`, that range, and with
  `work`, a work row's id beside its `from` and `to`, the calls that row stands for, which is how it is opened. Without `from`, read back from `to` a run at
  a time until `limit` rows are held; `before` is the next call's `to`.

## Driving it with drive.ts

Preconditions: the baseline, with `drive.ts <run> up --script '[{"text":"checking","tool":{"name":"bash","input":{"command":"echo approved"}}},{"tool":{"name":"bash","input":{"command":"echo again"}}},{"text":"all done"}]'`.

1. Start a conversation: `drive.ts <run> rpc conversation/start '{"cwd":"/tmp","id":"t1","approvals":"auto","author":{"id":"person:ada","name":"ada"}}'`. It answers with `t1`.
2. Run it to its end: `drive.ts <run> watch t1 --submit "check it" --until run_end`.
3. Read the timeline: `drive.ts <run> rpc timeline/watch '{"conversation":"t1"}'`. The first item's rows are a
   `notice`, a `user`, an `assistant` saying `checking`, a `work` with `"calls":{"execute":2}` and an `assistant`
   saying `all done`; its state is `idle`.
4. Open the work row: `drive.ts <run> rpc timeline/rows '{"conversation":"t1","from":<work.from>,"to":<work.to>,"work":"<work.id>"}'`.
   It answers two `call` rows with `"kind":"execute"`, `"status":"done"` and each command's output: `echo approved`
   and `echo again`.

## Contexts

- **Second client.** Both hold the same rows after the same commit; one that reads slowly gets there in fewer changes.
- **Provider.** Claude Code and agy name their tools their own way; the rows name the kind and the subject the same.

## Tests

Wire, in `packages/sigma/test/timeline.test.ts`: each use case above by its id.

## Gotchas

- A stream item is acknowledged before the next is sent (`@effect/rpc/Ack`). A client that never acknowledges gets
  one item and nothing more, on this watch and on `conversation/watch` alike.
- `timeline/rows` reads committed entries only: a call still running reads `interrupted` there. What runs now is the
  watch's to say.
- Thinking is shown while a response is written and is not committed, so it is in no row once its message lands.
  Claude Code sends its thinking as empty text: the row says that it thinks, not what.
- A window is counted in entries, so it can begin among calls made in a row. Those before it are then in the page
  before the window: one stretch of calls, two work rows, or a work row and a call.
- The text a harness writes is committed at most every 100 ms, and only when a frame arrives: the last characters before
  a long silence, such as a large tool call being written, show when the message is whole.
- Only Sigma's own loop shows a command's output while it runs. Past 4,096 characters that output is sent whole at each
  change, not appended.
- A worker's call answers when the worker has started, so its row has no `agent.state`: `status/watch` says how the
  worker's tree stands, the worker's own timeline what it does, and its parent's `state.jobs` lists it while it has an
  assignment in flight (`worker-job` in [Workers](./workers.md)). A hosted subagent's call, such as Claude Code's
  `Agent`, has one.
- A call that started an agent has no `output` unless it failed. A `wait_worker` call has `received`, empty when
  nothing came, and its `output` is then what sigma told the model about the wait.
- A call a code-mode script makes has no row. While one waits for a person, the script's call reads `waiting` and
  carries its approval; `state.approvals` names the call the script made.
- Not shown yet: an approval a subagent waits for is in the subagent's timeline, not its parent's `state.approvals`;
  a read-only server shows a run left in flight as working.

## With a real account

Preconditions: `drive.ts <run> up --real-claude --real-agy`, a scratch git repository with a file to change.

1. Start a Claude Code conversation that asks: `drive.ts <run> rpc conversation/start '{"cwd":"<repo>","id":"c1","provider":"claude","approvals":"ask","author":{"id":"person:ada","name":"ada"}}'`.
2. Watch `timeline/watch` from a client that acknowledges each item, submit a prompt that edits the file and runs a
   command, and answer each `state.approvals` entry with `approval/resolve`. Each call row goes `running`, `waiting`,
   `running`, `done`; an edit carries a `diff`, a command its `output`; the answer's text arrives as `a` ops; at the
   run's end the calls it made in a row become one `work` row.
3. The same with `"provider":"agy"`: the rows name `run_command` and `edit_file` as `execute` and `edit`, and a
   `reasoning` row holds Gemini's thinking while the response is written.
