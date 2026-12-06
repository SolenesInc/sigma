# A person can move a Claude Code call to the background

`conversation/background` now works in a Claude Code conversation. Sigma asks Claude Code to move the call's task, and records what Claude Code moved as a job of the conversation: a command or a subagent. The job is listed before the call has its result, its end comes back as a report, and `job/stop` and an interrupt of the idle conversation reach it.

```mermaid
sequenceDiagram
  participant P as Person
  participant S as sigma
  participant C as Claude Code
  P->>S: conversation/background
  S->>C: backgroundTasks(call)
  C-->>S: task_updated is_backgrounded
  Note over S: job-moved: record the job
  C-->>S: the call's result
  Note over S,C: the run goes on, the job works
  C-->>S: task_notification
  Note over S: job report, and a run for it
```

Three things a reader may not expect:

- Claude Code moves a call only once it has announced it as a task, about 3 s into a command. A move asked earlier answers `held`, says Claude Code moves it once it has, and sigma then asks Claude Code. A call that waits for a person answers `it has not started`, and nothing is kept for it.
- A subagent in the foreground moves too, and is recorded as a job of kind `agent`.
- This fixes a bug on main: a command Claude Code moved by itself at the command's timeout was no job while it worked, and its end read `Claude Code continued on its own`.

agy still answers that it cannot move a running call. The protocol does not change.
