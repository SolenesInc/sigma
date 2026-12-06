# Move a running call to the background

A person can now move the command that holds a run into the background while it runs. A client calls `conversation/background` with the conversation, and `call` to move one call only. The command goes on unbroken as a job, its call settles at once with what the command wrote so far, who moved it, the job's number and the file of its whole output, and the run goes on. The answer lists what moved and, for each call that stayed, why.

```mermaid
sequenceDiagram
    participant P as Person's client
    participant S as sigma
    participant C as bash call (holds the run)
    participant W as command (detached fiber)
    C->>W: starts the work, waits on it
    P->>S: conversation/background
    S->>C: move, by ada (in memory)
    C->>W: asks for the output file
    W-->>C: file named
    C->>S: one commit: job task + job record
    S-->>P: moved: [{call, job}]
    C->>S: call result: output so far + "Moved ... by ada as job 1"
    Note over S: the run goes on
    W-->>S: ends: job report starts a run
```

What to know:

- The protocol steps to 9, the one step for the background-jobs plot: `conversation/background`, `job/stop`, `background` on a call row, `by` and kind `agent` on `TimelineState.jobs` items, and the `agents` document in the view. attn's number lands right after this.
- Calls that Claude Code or agy run themselves stay, with a reason: `Connection.background` is on the adapter seam and says the harness cannot. The next child of the plot fills it in for Claude Code.
- A code mode script stays and says so. A call that waits for approval has not started.
- The sigma-env wire steps to 3: a `spill` frame asks a running command for its output file at once, which is how a moved command's file holds its output from the first byte.
- A bash call's work now runs in a fiber its tool task waits on, not inline. Nothing is committed for a call nobody moves.
