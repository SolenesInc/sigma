# Workers in the job list

A client now has one list of background work and one stop. The timeline's
`state.jobs` ends with an item of kind `agent` for each worker of the
conversation that has an assignment in flight, a brief from `start_worker`
or `assign_worker` it has not answered yet, and `job/stop` with that
item's id stops the worker.

```text
── idle · script script · /tmp · 0 tokens
   job agent: slowpoke        id /root/slowpoke, by sigma, call = the call that gave its newest assignment
```

- The item is read from the conversation's `agents` document when the
  timeline is made, so the view now carries that document. There is no job
  record, job task or job report for a worker.
- `job/stop` on a worker stops its run as `stop_worker` does, and its
  parent is told nothing. In the worker's own conversation it writes what
  `conversation/interrupt` writes: `◆ <name> interrupted`, listing the
  prompts it withdrew from the worker's inbox.
- A worker with no assignment in flight is refused `NoSuchJob`.
- Interrupting the idle parent still leaves its workers working, though they
  are listed.
- The `agents` document now holds each assignment in flight by its
  reporter's task. It held one flag per worker, which the first reporter to
  end cleared, so a worker given a second assignment while it answered the
  first read as having none.
- The protocol number does not change here: the step of "Move a running call"
  covers these additions.

A second commit removes an unawaited wait from the restart thought test in
`timeline.test.ts`. It never resolved, and its 90 s deadline failed
whichever test ran then, when the test process lived that long.
