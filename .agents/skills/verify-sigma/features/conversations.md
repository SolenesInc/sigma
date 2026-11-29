# Conversations and forks

A conversation is created with its settings, listed, reopened, owned by a task
or another conversation, and forked at any entry. `conversation/fork` forks a
conversation at any entry, with a chosen id, into a new conversation with the
same model, settings and approvals as the conversation has now (not as they
were at the fork's entry), so a prompt can be tried another way. The fork's
timeline holds what came before its entry, then
`◆ <author> forked the conversation here`, and `conversation/list` gives each
fork `fork: {of, at}`. The conversation it left is unchanged. On ChatGPT a fork
keeps its parent's prompt cache key, so it reads the history they share from
the cache (`cache-conversation-fork` in [Prompt cache](./prompt-cache.md)).

## Sub-features

- `conversation-options` [kernel] Create a conversation with options (§2.2): Start with model, instructions, tools, extensions and limits
- `conversation-owner` [kernel] Ownership kinds (§2, §3): A conversation is owned by a task or another conversation, and goes away with it
- `fork-at-entry` [kernel] Fork at any entry (R716-723, §3.7): Try another direction from an earlier point
- `fork-rpc` The client path for Fork at any entry (R716-723, §3.7): Try another direction from an earlier point
- `fork-shown` A fork's timeline says who forked it and holds only what came before, and `conversation/list` gives each fork the conversation and entry it goes on from
- `fork-document-policy` [kernel] Fork document policies: asOf, current, initial (§3.7): Each kind of state chooses what a fork inherits
- `conversation-list` [kernel] Conversation list (§2.2): Find conversations
- `conversation-reopen` [kernel] Reopen by id and continue (§2.2): Come back to a conversation
- `conversation-init` [kernel] `init` on create, fork and root writes per-call data in the creating commit.

## How to get to it

### People

None.

### Agents

- Call `conversation/fork` with `conversation`, `author`, `at` (the last entry the fork inherits) and an optional `id`.

## Driving it with drive.ts

Preconditions:

- A fresh run with no script, `drive.ts r up`: sigma echoes `You said: <prompt>`.
  Then `drive.ts r serve`, `drive.ts r client` and
  `drive.ts r rpc conversation/start '{"id": "talk", "cwd": "/tmp", "author": {"id": "ada", "name": "ada"}}'`.

- **Fork by number.** `drive.ts r say talk 'prompt one'`,
  `drive.ts r timeline talk --until idle`, `drive.ts r say talk 'prompt two'`
  and `drive.ts r timeline talk --until idle --save before-fork.timeline.txt`:
  both prompts and their answers. Take the first `sigma.run_end`'s id from
  `drive.ts r watch talk --save talk-view`, then
  `drive.ts r rpc conversation/fork '{"author": {"id": "ada", "name": "ada"}, "conversation": "talk", "at": <id>}'`:
  `"result": {"conversation": "<fork id>"}`, a new number such as `25`.
  `drive.ts r timeline <fork id>` holds `◆ ada started the conversation`,
  `ada: prompt one`, `sigma: You said: prompt one` and
  `◆ ada forked the conversation here` only. `drive.ts r say <fork id> 'prompt three'` and
  `drive.ts r timeline <fork id> --until idle --save fork.timeline.txt`:
  `ada: prompt three` and `sigma: You said: prompt three` under them.
  `drive.ts r timeline talk --save talk-after.timeline.txt` still ends with
  `ada: prompt two` and its answer.
- **The fork in the list.** `drive.ts r rpc conversation/list`: the fork's
  entry has `"fork": {"of": "talk", "at": <the first run_end's id>}` and
  `"title": "prompt one"`; `talk`'s has no `fork`.
- **The fork's view.** `drive.ts r watch <fork id> --save fork-view`:
  `"conversation": {"id": <fork>, "parent": {"conversationId": <talk's number>, "at": <the first run_end's id>}}`,
  and the inherited entries keep `"conversationId"` of `talk`.
- **Fork over the wire.** With the same `sigma.run_end` id, run
  `drive.ts r rpc conversation/fork '{"author": {"id": "ada", "name": "ada"}, "conversation": "talk", "at": <id>, "id": "other-way"}'`:
  `"result": {"conversation": "other-way"}`.
  `drive.ts r watch other-way --submit 'prompt four' --until run_end --save other-way`:
  the first exchange, then `prompt four` and `You said: prompt four`.
  `drive.ts r rpc conversation/context '{"conversation": "other-way"}'` lists
  only those entries. The same `id`
  again fails `InvalidConversationId` (`other-way already names a conversation`),
  and `"at": 9999` fails `NoSuchEntry`.

## Sources

Feature ledger area C: spec §2, §2.2, §3.7; README More Conversations and Forks; examples 02-forks, 03-owned-conversations, 07-harness-conversations.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- fork-rpc, fork-shown: a fork goes on from an earlier entry with only what came before it and the settings as they are now, the list says what it forked, and the conversation it left is unchanged

Wire, `packages/sigma/test/timeline.test.ts`:

- fork-shown: a fork's timeline says who forked it, and holds only what came before

Package, `packages/harness/test/harness.test.ts`:

- conversation-list, conversation-reopen: conversations are found again after a restart, with their agent and history
- reset-context, reset-handoff, fork-at-entry: a fork that resets starts a new context with its handoff, and the original and the fork's earlier entries keep theirs

## Gotchas

None recorded yet.
