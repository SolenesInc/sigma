# ChatGPT providers can take their token from a command

A `[providers.<id>]` table with `driver = "openai"` may now set
`credential_command = ["prog", "arg", ...]`. Sigma runs it when it holds no
usable token, reads `{"access_token", "expires_at_ms"}` from stdout, and runs
it again once that token expires or ChatGPT turns it down. Such a provider
keeps no `auth/<id>.json`, is never refreshed or revoked by sigma, lists no
sign-in methods, and refuses `sigma login`/`logout` saying the command
supplies its credential. A failing command ends the run `signed_out` with its
first stderr line, and `providers/list` shows the same message.

Why: copies of one ChatGPT sign-in break each other when each refreshes, so
test homes on several machines get one shared sign-in through a command, and
only that command's owner refreshes.

Trade-off: the command has no time limit, as ChatGPT's own requests have
none; a command that hangs holds that provider's runs and `providers/list`.
No wire change.
