A hosted harness that ends its own background command "stopped" (Claude Code's "stopped"/"killed" task notification, `packages/claude/src/process.ts:119`) now ends the job through `endJob`, as before engine jobs landed. `endCommand` took the `endStopped` route for any "stopped" end, so this end was told twice (the hosted process reports it itself) and its summary was lost.

Only the job task's abort, where sigma itself stops the work, still uses `endStopped`.

Review: the finding was confirmed by an independent native subagent before this fix. The scripted hosted test fails on `origin/main` (two identical reports) and passes with the change. No separate adversarial reader ran on this one-argument change.
