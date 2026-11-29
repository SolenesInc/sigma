# Quiet when idle

Sigma works only when something changes. A server with no run working uses no
CPU, whoever is connected to it.

## Sub-features

- `idle-server` keeps the server's CPU time flat while no run works.

## How to get to it

### People

- Run `sigma serve`, or `sigma exec`, and leave the server with no run working.

### Agents

- Keep a `conversation/watch` open on a conversation that is idle.

## Driving it with drive.ts

Preconditions:

- A fresh run with no script, `drive.ts r up`. Claude is then the fake that
  plays `models`, so the server's one probe of it runs before the measuring,
  not against a real `claude`. `evidence/fake-claude/log.ndjson` holds that
  single probe.

- **Settle, the server.** Run `drive.ts r serve`, `drive.ts r client` and
  `drive.ts r rpc providers/list '{}'`, which runs the one probe of Claude
  first: `claude` is `ready` with
  `"account": "person@example.com · Claude Max"`. Then
  `drive.ts r rpc conversation/start '{"cwd":"/tmp","author":{"id":"ada","name":"ada"}}'`,
  whose reply names `<id>`, `drive.ts r say <id> hi` and
  `drive.ts r timeline <id> --until idle --save settled.timeline.txt`:
  `sigma: You said: hi` over `── idle`.
- **Measure.** Run `drive.ts r idle`. It reports the server's CPU time over
  10 s, such as `server pid <pid>: 0.00s CPU in 10s`, and saves `idle.txt`.
  It reads `0.00s` or `0.01s`: a hundredth of a second is the measuring tick.
  `0.02s` or more, twice in a row, is a finding. Right after the answer the
  server may read `0.02s` or `0.03s` once; run `idle` again.

## Contexts

None.

## Tests

Stack, `packages/sigma/test/stack.test.ts`:

- idle-server: a server with no run in flight uses no CPU

## Gotchas

- Measure after the answer settles: save the timeline print first, then run
  `idle`.
