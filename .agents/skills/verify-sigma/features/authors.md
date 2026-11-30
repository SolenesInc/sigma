# Authors

Every call that changes a conversation names who made it, so the transcript
says who did what, whichever client did it. An author is two strings the
client chooses, `{"id", "name"}`: Sigma stores both on the change's entry,
shows the name, and never interprets either. `sigma exec` acts as the author
it was started with, which a program that starts it for someone sets;
otherwise as the system's user.

## Sub-features

- `author-every-change` records the author of `conversation/start`,
  `conversation/submit`, `conversation/interrupt`, `submission/withdraw`,
  `conversation/compact`, `conversation/continue`, `conversation/fork`,
  `conversation/select_model`, `conversation/reset`,
  `conversation/configure` and `approval/resolve` on a committed entry:
  `sigma.started`, `sigma.user`, `sigma.interrupted`, `sigma.withdrawn`,
  `pi.compaction` (or the `/compact` input's `sigma.user` on Claude),
  `sigma.continued`, the fork's own `sigma.forked`, `sigma.model`,
  `pi.reset`, `sigma.configured` and `sigma.approval`, each with
  `"author": {"id", "name"}`.
- `author-launch` makes `exec` act as `SIGMA_AUTHOR_ID` and
  `SIGMA_AUTHOR_NAME`, else as `USER`, else as the system's user name, on the
  `sigma.started` and `sigma.user` it commits, and a client's timeline reads
  them under that name: `◆ Erika started the conversation` and
  `Erika: <prompt>`.

## How to get to it

### People

- Run `sigma exec` with `SIGMA_AUTHOR_ID` and `SIGMA_AUTHOR_NAME` set.

### Agents

- Pass `author` to any of the calls above on the home's socket.
- Run `sigma exec` with `SIGMA_AUTHOR_ID` and `SIGMA_AUTHOR_NAME` set.

## Driving it with drive.ts

Preconditions:

- A fresh run whose script is
  `[{"text": "checking", "tool": {"name": "bash", "input": {"command": "echo held"}}}, {"text": "checking again", "tool": {"name": "bash", "input": {"command": "echo held"}}}, {"text": "done"}]`,
  `drive.ts r up --script s.json`, then `drive.ts r serve` and `drive.ts r client`.

- **Every act names its author.** Act as Erika over the wire:
  `drive.ts r rpc conversation/start '{"id": "shared", "cwd": "/tmp", "author": {"id": "person:p-7k3f9m", "name": "Erika"}}'`,
  `drive.ts r rpc conversation/submit '{"conversation": "shared", "requestId": "go-1", "author": {"id": "person:p-7k3f9m", "name": "Erika"}, "text": "go"}'`,
  `drive.ts r timeline shared --until waiting` (`approval <id>: allow bash(echo held)?`),
  `drive.ts r rpc conversation/interrupt '{"conversation": "shared", "author": {"id": "person:p-7k3f9m", "name": "Erika"}}'`,
  `drive.ts r timeline shared --until idle`,
  `drive.ts r rpc conversation/continue '{"conversation": "shared", "author": {"id": "person:p-7k3f9m", "name": "Erika"}}'`,
  `drive.ts r timeline shared --until waiting`, then
  `drive.ts r rpc approval/resolve '{"conversation": "shared", "approval": "<id>", "allow": true, "author": {"id": "person:p-7k3f9m", "name": "Erika"}}'`
  with the id its approval line names: `"accepted": true`.
  `drive.ts r timeline shared --until idle --save erika.timeline.txt`:
  `◆ Erika started the conversation`, `Erika: go`, `◆ Erika interrupted`
  over the run's `✗ interrupted: aborted`, `◆ Erika continued` and
  `sigma: done`, each call folded into a `▸ worked` row.
  `drive.ts r timeline shared --unfolded --save erika-unfolded.timeline.txt`
  shows the answered call: `▸ bash(echo held) · done · allowed by Erika`.
- **Exec as someone.** `SIGMA_AUTHOR_ID=person:p-bo SIGMA_AUTHOR_NAME=Bo drive.ts r sigma exec -c e1 hello`,
  then `drive.ts r watch e1`: `sigma.started` and `sigma.user` hold Bo's author.
  `drive.ts r timeline e1 --save bo.timeline.txt`:
  `◆ Bo started the conversation` and `Bo: hello`.
- **Committed.** `drive.ts r watch shared --save authors`: `sigma.started`,
  `sigma.user`, `sigma.interrupted`, `sigma.continued` and `sigma.approval`
  hold `"author": {"id": "person:p-7k3f9m", "name": "Erika"}`.
- **Two people on the wire.** Run
  `drive.ts r rpc conversation/fork '{"conversation": "shared", "at": <last entry id>, "author": {"id": "person:p-bo", "name": "Bo"}}'`
  and `drive.ts r watch <fork id>`, the number the fork answers: the fork's last entry is `sigma.forked`
  with Bo's author, after the entries it inherits with Erika's.
  `drive.ts r timeline <fork id>`'s last row is `◆ Bo forked the conversation here`
  under Erika's rows.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- author-every-change: two people steer one conversation, and its committed entries name who made each change

Stack, `packages/sigma/test/stack.test.ts`:

- answer-author, author-launch: sigma exec acts as SIGMA_AUTHOR_ID and SIGMA_AUTHOR_NAME, else as USER, else as the system's user name

## Gotchas

- `drive.ts` runs `sigma` as `USER=ada`, so without `SIGMA_AUTHOR_*` `exec`
  acts as `{"id": "ada", "name": "ada"}`.
- An interrupt of an idle conversation is still recorded: it names who asked,
  and no `sigma.run_end` follows it.
- A withdrawal an interrupt or a failed run made names no author; the
  `sigma.interrupted` entry or the run's end says what happened. The interrupt's
  reply, its `sigma.interrupted` entry and that entry's timeline row list each
  prompt it withdrew with the `author` who wrote it, which is how a client gives
  back only the prompts of its own person.
- A compaction that found nothing to summarize commits nothing, so it names
  no one.
- `submission/update` is the one call that writes no entry of its own: its
  `author` shows as `editedBy` in the data of the prompt's `sigma.user` entry
  once it runs, next to the `author` who wrote it. Only the last editor shows:
  a prompt edited twice names the second editor, and a prompt withdrawn after
  an edit names no editor.
