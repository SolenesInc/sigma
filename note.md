Sigma now has live tests that notice when a new Claude Code breaks forking or resuming a session. They play on the real bundled Claude Code, with the model server standing in for the model, and need no account:

- `fork_mid_and_end` forks a conversation after its first exchange and again at its end. Each fork's model must be sent exactly what the parent held at that entry.
- `remembers_after_kill` SIGKILLs the server between two runs. The next server's Claude Code must resume the session with what was said before the kill.

A tape's `expect_outbound` can now pin a request's whole `history` (`<role>: <text>` per message), not only its newest message. A lane can also branch: a mid-conversation fork asks at a lane and turn its parent asked at too, so the tape names a `branch` for each, and a request is answered by the branch its expectation matches. A journey with `kills: true` runs its server as the `sigma` binary so it can be killed.

The tests fail when the history isn't carried. Each of these breaks fails the matching test: dropping `--resume` on a resume, dropping `--resume-session-at` or `--resume` on a fork, and dropping `--fork-session`.
