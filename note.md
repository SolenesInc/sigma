CI's `stack` part sometimes never finished: `bun run check` printed every part but `stack`, and GitHub cancelled the job about 6 hours later (run 46315806247, issue #150).

The cause was a deadlock inside `bun test`. Four stack tests run their sigma server in the test's own process and release a bash `cat <fifo>` call with `writeFileSync(fifo)`. Opening a fifo for writing blocks until a reader opens it, and the reader is the `cat` that this same thread's server still had to spawn. When the test got to the write first, the thread blocked in `openat` for good, so no test timeout could fire and the process never exited.

```mermaid
sequenceDiagram
  participant T as test (JS thread)
  participant S as in-process server (same thread)
  participant C as cat fifo
  T->>T: writeFileSync(fifo): open blocks for a reader
  Note over T,S: the thread is blocked, so S never spawns C
```

The gates now open with `fs/promises` `writeFile` (it waits on a worker thread), under the shared deadline, and a journey's `write` does the same. Before the fix, 3 of 24 piped stack runs (8 at a time) hung in that `openat`. After it, 0 of 48 did.
