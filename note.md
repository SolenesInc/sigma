# job/stop: stop one background job

A client can now stop one background job of a conversation, working or idle, and the others keep working.

```text
job/stop {conversation, job, author}
  -> record: stoppedBy = author, then abort the job task
  -> job task abort: harness stops the work (Claude Code stopTask)
                     record state = stopped
                     report written as a *write* submission: idle -> recorded now, no run
                                                             working -> placed at the run's next step or end
```

- The timeline shows `First sleep (job, stopped): The background command "First sleep" was stopped by ada.` and the other job stays under the status line. `TimelineState.jobs` items gain `by`.
- `conversation/interrupt` on an idle conversation goes the same path, so its reports now join at the stop instead of with the next run.
- Refusals: `NoSuchJob`, `JobEnded` (says how it ended), `CannotStopOneJob`. agy can stop jobs only all at once (`session/cancel` also ends an open turn), so its jobs are refused; interrupting the idle conversation still stops them all.
- No protocol step: "Move a running call" carries it (D11 of s-8jhzfg).
