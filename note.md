# The job moves to the engine

A conversation's jobs (`JobsDoc`, `JobRecord`), the job report and the background command's job task now live in
`packages/harness` instead of `packages/hosted`. Engine commands, a person's stop and the move to the background
(plan s-8jhzfg) will build on these same three, so there will be no second job store.

- Kinds: `hosted.jobs` → `jobs`, `hosted.report` → `job_report`, `hosted.command` → `command`. A subagent's
  `hosted.job` and `hosted.job-anchor` stay in hosted.
- Each job and each report's data names who runs it (`by`, today the harness's name, such as `Claude Code`).
- The command task waits on a link of `{ end, stop }`. Hosted links a harness's background command with its end
  and its stop.
- Protocol 8, because clients read the renamed kinds. attn follows in its own landing. Stores made before this are
  not migrated.

Behavior is unchanged. Driven on a fake Claude Code: a background command is listed in `jobs` with
`by: "Claude Code"`. After a kill and a restart it reads `cut off`, with one `job_report` committed by the
`command` task.
