# A lost Claude Code session now answers the question, on the recording too

`fixtures/claude/session_gone.ndjson` is re-recorded from the real Claude Code on claude-haiku-5-5 with the labeled record sigma sends since 3d820e3. The old recording held the bug: the fresh session answered the retold `Reply with exactly: noted`. The new one answers `PLUM`, and `claude-session-gone` expects it.

| journey                                          | model  | passed |
| ------------------------------------------------ | ------ | ------ |
| session_gone (answers PLUM)                      | haiku  | 10/10  |
| session_gone                                     | sonnet | 5/5    |
| resume_after_kill (`resumed ok`, no second Bash) | haiku  | 10/10  |
| resume_after_kill                                | sonnet | 5/5    |

In 2 of the 10 haiku resume_after_kill runs Claude Code refused to resume the session killed mid-call, so sigma started a fresh one with the whole record; both answered right. No product code changes.
