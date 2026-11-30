**A stop no longer cuts off a call Claude Code runs beside one that waits for approval.**

The previous landing let `server/stop` skip work that waits for a person. For a Claude Code or agy run, one call asking took the whole run as waiting, so a read-only command Claude Code ran beside it was cut off. Now a harness's run waits for a person only while none of its own calls runs. The stop waits for the running call and goes on once only the person is left. A foreground Claude Code subagent whose call asks no longer holds the stop either (it did before).

Checked live with real Claude Code 2.1.312:

- With `cat pipe` running beside a waiting `Read`, the stop held, then answered 64 ms after the pipe was fed. The next server kept the command's output (`piped`) and asked about the read again.
- With a foreground subagent's `Bash` waiting, the stop answered in 279 ms.

Trade-off: the hold re-reads on live-call commits only after a pass where a run's own call kept it running, so streaming does not wake every hold.
