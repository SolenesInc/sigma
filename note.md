# A lost Claude Code session, proven on the real Claude Code

**What changed for you**

- `live.test.ts` now plays a fourth journey on the bundled Claude Code, `retold_after_session_lost`: the server is killed and the next one gets a fresh Claude Code configuration folder, so `--resume` fails and sigma starts a fresh session. The tape pins that session's first request word for word: the record of the conversation, as the retelling (3d820e3) sends it. A resume, or a retelling missing an entry, is a request the tape refuses.
- Live tests no longer leave a `/tmp/sigma-tape-claude-*` folder per journey.

**Why the second needed a product change**

Claude Code appends its session's last lines (title, cost) as it exits. The Agent SDK's close ends its stdin and returns at once, so an in-process server's stop came back before that write, and the write recreated the folder the test had just removed. Closing an **idle** Claude Code now awaits the SDK's `return()`, which waits for the exit (about 20 ms). A Claude Code in a turn or holding a job ignores the end of its input for the SDK's 2 s grace, so its close still does not wait.

```
close(idle)  -> return(): stdin ends -> Claude Code writes last lines, exits -> close returns
close(busy)  -> as before: no wait; the SDK sends SIGTERM 2 s later
```

Seed s-wvctk3, part 2. `fixtures/claude` was not re-recorded: it already names the bundled Claude Code 2.1.312 (Orchestrator's decision on the seed).
