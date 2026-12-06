# Background commands are jobs of the engine

A model can now start `bash` or `powershell` with `background: true`. The call answers at once ("Started in the background as job N. Its output is written to <file>."), the conversation lists the job, and its end comes back as a report from the job:

```mermaid
stateDiagram-v2
  [*] --> working: bash/powershell with background
  working --> done: command exits 0
  working --> failed: exit code, or its time limit (timeout, else 1800 s)
  working --> stopped: stop_job, job/stop, idle interrupt
  working --> cut_off: server restart
  done --> [*]: report as input, starts a run when idle
  failed --> [*]: report as input
  cut_off --> [*]: report as input, told once
  stopped --> [*]: report as a write, no run, names who stopped it
```

- Sigma's jobs are numbered 1, 2, … per conversation, so a model names them for `stop_job`; `job/stop` stops them one at a time too.
- The whole output goes to a file from the first byte, local and remote; the report ends with the output's tail and where the file is.
- In a Claude Code or agy conversation, a report of a job sigma ran is sent to the harness as its next prompt.
- The `jobs` document keeps ended jobs, without their output, and is stored whole on each change: about 230 bytes per job whatever the command prints (`scripts/jobs-doc-size.ts`), so about 224 KB per commit after 1,000 jobs. No cap now.
- A background command keeps an idle server up until it ends; `server/stop` does not wait for one, and the next server reads it cut off.
