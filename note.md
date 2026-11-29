# The timeline: a conversation as the rows a chat draws

Sigma gains a second way to watch a conversation, for clients that draw a chat instead of reading the log.
`timeline/watch` sends rows a client draws as they are (a message, a call with its approval, result and duration,
a notice), the conversation's state beside them, and then each change as a few operations. `timeline/rows` reads
older rows a run at a time, and opens a work row. Nothing uses it yet: attn's chat view will, and the test client
that replaces the TUI.

```mermaid
flowchart LR
  H[Claude Code / agy] --> L[(log: entries)]
  L --> T[timeline: rows + state]
  T -->|ops: set, delete, append, splice| C[client's copy]
  C -. ack .-> T
```

What a reader of `main` should know:

- **A slow client skips commits.** A watch holds only the newest view; each acknowledgement gets the difference
  since what that client last received. On a real 600-word Claude Code answer, a client acknowledging at once got 98
  changes in 9.7 KB, one acknowledging every 2 s got 6 changes in 4.8 KB, and both ended on the same rows.
  `conversation/watch` sent 233 KB at every pace. `conversation/watch` is unchanged, with its `FellBehind`.
- **Thinking is shown and never committed.** A hosted harness's thinking is `pi.live.thought`, apart from the
  partial message an interrupt keeps. Claude Code sends it empty, so its row says that it thinks, not what.
- **Finished work folds.** Once a run is over, everything before its last words is one work row. Whether the words
  between calls should stay is an open product choice.
- **The limits carry receipts** from 400 Claude Code sessions (132,956 calls); see `timeline/present.ts`.

Reviewed twice by independent readers before landing; what they found is fixed in the last two commits, each with
a test that fails without it. Known gaps are in the feature map's gotchas (`features/timeline.md`): a subagent's
approval is not in its parent's state, a read-only server shows a run left in flight as working, and a window that
begins inside a run shows that run as two work rows.
