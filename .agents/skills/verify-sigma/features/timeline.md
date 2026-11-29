# Timeline

A client that draws a conversation watches its timeline: rows it can draw as they are, and the conversation's state
beside them. A run reads as the prompt, the calls as they happen, each with what it acts on and how it went, and the
answer; once the run is over its work is one row.

## Sub-features

- `timeline-rows` a watch opens with the conversation's rows and state, the same for a client that watched the run and one that opens it later
- `timeline-fold` a finished run's calls and the words between them are one work row, and the row's range answers them
- `timeline-approval` a call that waits for a person reads as waiting, with the approval to answer it by, then as what was answered
- `timeline-append` text being written grows by the characters added, and its row keeps its place when it is committed
- `timeline-page` a window names the entry before its rows, and the rows before them are read back a run at a time; rows read back to an entry inside a run say how its calls went
- `timeline-thought` what a harness thinks is a row while it thinks, and is in no entry, also when the run is stopped then
- `timeline-slow` a client that reads slowly is not dropped: it skips commits and gets fewer, larger changes
- `timeline-unknown` an unknown conversation and a window that is not one are refused by name
- `timeline-providers` a call reads as the same kind, named by what it acts on, whether Sigma, Claude Code or agy ran it

## How to get to it

### People

None. The TUI draws the view's entries itself.

### Agents

- `timeline/watch` with `conversation` and an optional `window`: first a `timeline` item, then `change` items whose
  `ops` apply to it. The ops are the view's: `s` sets, `d` deletes, `a` appends text, `p` splices.
- `timeline/rows` with `conversation`: the rows of committed entries. With `from` and `to`, that range, and with
  `unfolded` every call as its own row, which is how a work row is opened. Without `from`, read back from `to` a run at
  a time until `limit` rows are held; `before` is the next call's `to`.

## Driving it with drive.ts

Preconditions: the baseline, with `drive.ts <run> up --script '[{"text":"checking","tool":{"name":"bash","input":{"command":"echo approved"}}},{"text":"all done"}]'`.

1. Start a conversation: `drive.ts <run> rpc conversation/start '{"cwd":"/tmp","id":"t1","approvals":"auto","author":{"id":"person:ada","name":"ada"}}'`. It answers with `t1`.
2. Run it to its end: `drive.ts <run> watch t1 --submit "check it" --until run_end`.
3. Read the timeline: `drive.ts <run> rpc timeline/watch '{"conversation":"t1"}'`. The first item's rows are a
   `notice`, a `user`, a `work` with `"calls":{"execute":1}` and an `assistant` saying `all done`; its state is `idle`.
4. Open the work row: `drive.ts <run> rpc timeline/rows '{"conversation":"t1","from":<work.from>,"to":<work.to>,"unfolded":true}'`.
   It answers an `assistant` saying `checking` and a `call` with `"kind":"execute"`, `"subject":"echo approved"`,
   `"status":"done"` and the command's output.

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
- A window is counted in entries, so it can begin inside a run. That run's older work is then in the page before the
  window, as a work row of its own once the run is over: one run, two work rows.
- The text a harness writes is committed at most every 100 ms, and only when a frame arrives: the last characters before
  a long silence, such as a large tool call being written, show when the message is whole.
- Only Sigma's own loop shows a command's output while it runs. Past 4,096 characters that output is sent whole at each
  change, not appended.
- Not shown yet: an approval a subagent waits for is in the subagent's timeline, not its parent's `state.approvals`;
  a read-only server shows a run left in flight as working; code mode's nested calls and a failed compaction have no row.

## With a real account

Preconditions: `drive.ts <run> up --real-claude --real-agy`, a scratch git repository with a file to change.

1. Start a Claude Code conversation that asks: `drive.ts <run> rpc conversation/start '{"cwd":"<repo>","id":"c1","provider":"claude","approvals":"ask","author":{"id":"person:ada","name":"ada"}}'`.
2. Watch `timeline/watch` from a client that acknowledges each item, submit a prompt that edits the file and runs a
   command, and answer each `state.approvals` entry with `approval/resolve`. Each call row goes `running`, `waiting`,
   `running`, `done`; an edit carries a `diff`, a command its `output`; the answer's text arrives as `a` ops; at the
   run's end the calls become one `work` row.
3. The same with `"provider":"agy"`: the rows name `run_command` and `edit_file` as `execute` and `edit`, and a
   `reasoning` row holds Gemini's thinking while the response is written.
