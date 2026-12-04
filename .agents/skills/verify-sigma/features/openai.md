# OpenAI

A conversation started with `--provider openai` is answered by ChatGPT through
the person's ChatGPT sign-in, at `<home>/auth/openai.json`, with the
conversation's model and effort. Sigma runs the loop and its own tools, with
the same approvals as any conversation. An expired token is refreshed and
saved back once; a refresh that is turned down ends the run failed with a
message saying to sign in again, and `providers/list` shows the provider
signed out with that message. A missing or invalid sign-in file fails the run
with its own message, and `providers/list` shows `not signed in to ChatGPT`.
A provider `config.toml` names with
`driver = "openai"` is a second ChatGPT account, at `<home>/auth/<id>.json`.
One whose table sets `credential_command` gets its token by running that
command instead: sigma keeps no sign-in for it and signs it neither in nor
out.

## Sub-features

- `openai-answer` streams ChatGPT's answer and commits it as a `pi.assistant` entry.
- `openai-tools` runs sigma's tools for ChatGPT, asking before calls that
  change things.
- `openai-refresh` refreshes an expired or turned-down token once and saves
  it to `auth/openai.json`.
- `openai-signed-out` fails the run with
  `not signed in to ChatGPT: could not read <path>`.
- `openai-invalid` fails the run with `<path> is not valid` for a file that
  is not a sign-in.
- `openai-expired` fails the run with
  `the ChatGPT sign-in expired; sign in again (token refresh failed (...))`
  when the refresh is turned down (400 or 401), and lists the provider
  `signed_out` with that message. A refresh ChatGPT could not answer, such
  as a 503, fails the request with
  `could not refresh the ChatGPT sign-in (...)`, which is tried again, and
  leaves the provider `ready`.
- `openai-failed` fails the run with ChatGPT's reason: a usage limit, a
  failed response, a stream cut off, or an HTTP error with its body
  (`ChatGPT answered 400 with an empty body` when it sent none).
- `openai-models` lists ChatGPT's models from ChatGPT once signed in, saved
  to `<home>/cache/openai-models.json`, else the saved list, else the one
  sigma ships.
- `openai-default-model` starts a conversation that names no model on the
  first model the account's list offers, best first and hidden ones left out,
  as Codex picks it.
- `openai-model` sends the conversation's model and effort, and a switched
  one from the next run.
- `openai-new-model` answers a run on a model ChatGPT lists that the list
  sigma has lacks, such as one ChatGPT added since, even while the server
  runs: each such run asks ChatGPT for its list before it starts, with no
  `models/list` first. A model ChatGPT doesn't list either ends the run
  failed, reason `no_model`, with `Model openai/<model> is not available`.
- `openai-sign-in` signs in by OpenAI's documented flow for open-source apps:
  a first sign-in registers sigma, later ones ask as the client ChatGPT issued
  and a sign-out revokes the token and keeps the registration, which a second
  sign-out forgets, in [Sign-in](./sign-in.md).
- `openai-credential-command` runs a provider's `credential_command`, which
  prints `{"access_token": "...", "expires_at_ms": <ms>}`, when sigma holds
  no token for it that is unexpired, and again once that one has expired or
  ChatGPT turned it down. While the command still prints a token ChatGPT turned
  down twice, sigma never sends it: a run ends failed, reason `signed_out`, and
  the provider is listed `signed_out`, each with
  ``ChatGPT turned down the token `<command>` prints``. Sigma never writes `auth/<id>.json` for it, nor
  refreshes or revokes its token. A command that fails or prints anything
  else ends the run failed, reason `signed_out`, with
  `` `<command>` failed (exit <n>): <its first stderr line> `` or
  `` `<command>` printed no {"access_token", "expires_at_ms"}``, and
  `providers/list` shows the provider `signed_out` with that message, or
  `ready` with its account once the command answers. It lists no `signIn`
  methods, and signing it in or out is refused, in [Sign-in](./sign-in.md).
- `openai-instructions` tells ChatGPT the `AGENTS.md` files and skills, and
  sends the skills a message names, in
  [Instructions and skills](./skills.md).
- `openai-grammar-tools` [kernel] offers a tool whose parameters are a grammar
  as a custom tool; the raw text of a call reaches the tool as its one string
  argument, and goes back to ChatGPT as raw text.
- `openai-code-mode` runs code-mode models' scripts, in
  [Code mode](./code-mode.md).

## How to get to it

### People

- Run `sigma exec --provider openai '<prompt>'`, with `--model` and `--effort`.
- Run `sigma login openai` and `sigma logout openai`.
- Set `credential_command = ["<program>", "<arg>", ...]` in a
  `[providers.<id>]` table with `driver = "openai"` in
  `SIGMA_HOME/config.toml`; the next server reads it.

### Agents

- Run `sigma exec --provider openai '<prompt>'`.
- Call `conversation/start` with `"provider": "openai"`.
- Set `credential_command` in `SIGMA_HOME/config.toml`, as people do.
- Set `SIGMA_OPENAI_URL` in the environment of the command that starts the server, to send sign-ins and requests to another address. `--fake-openai` sets it, and the stack tests use it.

## Driving it with drive.ts

Preconditions:

- Each step starts from a fresh run and ends with `drive.ts r down`. Claude
  is the recorded fake `models` unless a step says otherwise, so
  `providers/list` shows `claude` ready as `person@example.com · Claude Max`.
- `--fake-openai` signs the run in to a fake ChatGPT. Each fixture holds one
  conversation from its first prompt: start a new conversation for each, or
  the requests come out `differs`.
- The failure steps need no sign-in; **Expired, live** also needs network
  access to `auth.openai.com` and `api.openai.com`.

- **Answer.** `drive.ts r up --fake-openai text_answer`, `drive.ts r serve`,
  `drive.ts r client`, and `drive.ts r rpc providers/list '{}'`: `openai` is
  `ready` with `"account": "ada@example.com · ChatGPT Plus"`. Run
  `drive.ts r rpc conversation/start '{"cwd": "/tmp", "author": {"id": "ada", "name": "ada"}, "provider": "openai"}'`:
  it names the conversation `<id>`, on `"model": "gpt-5.5"`. Run
  `drive.ts r say <id> hello` and
  `drive.ts r timeline <id> --until idle --save answered.timeline.txt`:
  `ada: hello`, `sigma: Hello there`, and `── idle · openai gpt-5.5`.
  `drive.ts r watch <id> --save answer` shows the `sigma.user` `hello`, a
  `pi.assistant` `Hello there` with `"api": "openai-codex-responses"` and
  `"provider": "openai"`, and a `sigma.run_end` with `"outcome": "answered"`.
  `evidence/fake-openai.ndjson` holds one request, `as recorded`, with
  `"model": "gpt-5.5"`, whose `instructions` name only tools its `tools`
  offers, by the same name.
- **Tools.** `drive.ts r up --fake-openai tool_call,tool_denied`,
  `drive.ts r serve`, `drive.ts r client`, and start a conversation on
  `openai` as in **Answer**. Run `drive.ts r say <id> 'what does echo say?'`
  and `drive.ts r timeline <id> --until waiting --save asking.timeline.txt`:
  `sigma: Let me look.` over `▸ bash(echo hi) · waiting · approval <n>`, and
  `── waiting` over `approval <n>: allow bash(echo hi)?`. Run
  `drive.ts r allow <id>` and
  `drive.ts r timeline <id> --until idle --unfolded --save allowed.timeline.txt`:
  `▸ bash(echo hi) · done · allowed by ada` with its output `hi`, then
  `sigma: It printed hi.` `drive.ts r watch <id> --save tools` shows a
  `pi.assistant` calling `bash`, a `sigma.approval`, the `pi.tool-result`
  `hi`, the answer and a `sigma.run_end` `answered`. For the denial, start a
  second conversation the same way, send the same, and run
  `drive.ts r deny <id>` and
  `drive.ts r timeline <id> --until idle --unfolded --save denied.timeline.txt`:
  `▸ bash(echo hi) · denied · denied by ada` and
  `sigma: I was not allowed to run it.` The fake plays the recordings with
  their `Bash` renamed to sigma's `bash`; the denial's request `differs` only
  in its result's wording, which the harness wraps:
  `<harness>\n[error] denied by ada: the person did not allow this call\n</harness>`.
- **Exec.** `drive.ts r up --fake-openai tool_denied,tool_call`,
  `drive.ts r sigma exec --provider openai 'what does echo say?'`: exit 0,
  stdout `Let me look.` and `I was not allowed to run it.`, stderr
  `› bash(echo hi)` then
  `denied bash(echo hi): exec cannot ask, pass --auto to allow calls`. Then
  `drive.ts r sigma exec --provider openai --auto 'what does echo say?'`:
  exit 0, stdout ends `It printed hi.`, stderr `› bash(echo hi)`.
- **Model.** `drive.ts r up --fake-openai text_answer,text_answer`,
  `drive.ts r sigma exec --provider openai --model gpt-5.5 --effort low hello`:
  exit 0, `Hello there`. Take the id from `drive.ts r rpc conversation/list`,
  run
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "bo", "name": "bo"}, "selection": {"provider": "openai", "model": "gpt-5.5", "effort": "high"}}'`,
  then `drive.ts r sigma exec --conversation <id> hello`: exit 0.
  `fake-openai.ndjson` shows request 1 with `"reasoning": {"effort": "low"}`
  and request 2 with `"effort": "high"` and the first exchange in its
  `input`. Both are `differs`: the recording sent no effort, and the second
  recording held one prompt with no history. `watch <id>` shows the
  `sigma.model` entry between the two runs.
- **Models, signed in.** In a fake-signed-in run, `drive.ts r serve` and
  `drive.ts r rpc models/list '{}'`: `openai` has `"defaultModel": "gpt-5.5"`,
  the model the recordings were made on, which the fake lists first, then the
  list sigma ships from `gpt-6.2-sol`, each with `efforts` and a
  `defaultEffort`. `home/cache/openai-models.json` holds that list.
- **Default model.** In a run with no sign-in, `drive.ts r serve` and
  `drive.ts r rpc models/list '{}'`: `openai` has
  `"defaultModel": "gpt-6.2-sol"`, the first of the list sigma ships, since
  ChatGPT can't be asked.
- **New model.** `drive.ts r up --fake-openai text_answer`, then
  `drive.ts r sigma exec --provider openai --model gpt-5.5 hello`, with no
  `models/list` before it: exit 0, `Hello there`. The fake lists `gpt-5.5`
  and the list sigma ships does not, so sigma asked the fake for its list
  first: `home/cache/openai-models.json` now holds `gpt-5.5`. Then
  `drive.ts r sigma exec --provider openai --model gpt-nowhere hello`: exit 1,
  stderr `Model openai/gpt-nowhere is not available`, and
  `fake-openai.ndjson` still holds one request.
- **Failures.** `drive.ts r up --fake-openai usage_limit,stream_cut`,
  then `drive.ts r sigma exec --provider openai hello` twice: each
  exits 1, with stderr
  `You have hit your ChatGPT usage limit (plus plan).`, then stdout
  `Hel` and stderr `the response stream ended before the response finished`.
  A response ChatGPT failed on its side (`server_error`) is tried again after
  a backoff of 2 s, then 4 s and 8 s, not ended at once.
- **Refresh, faked.** `drive.ts r up --fake-openai refresh --openai-refreshes 1`,
  then `cat /tmp/sigma-verify/r/home/auth/openai.json`: `"refresh_token": "first-refresh"`.
  `drive.ts r sigma exec --provider openai hello`: the fake turns the token
  down with a 401, sigma refreshes once and asks again, and the run exits 0
  with `Hello there`. The file now holds `"refresh_token": "refresh-1-refresh"`,
  a new `access_token` and a later `expires_at_ms`. Take the id from
  `drive.ts r rpc conversation/list` and run
  `drive.ts r sigma exec --conversation <id> again`: exit 0, `Hello again`,
  with no second refresh, so the file is unchanged. `fake-openai.ndjson`
  holds three requests, all `as recorded`, the third with the first exchange
  before `again`. `drive.ts r rpc providers/list '{}'` lists `openai` as
  `"status": "ready"`, `ada@example.com · ChatGPT Plus`.
- **Expired, faked.** `drive.ts r up --fake-openai refresh`, with no
  refreshes granted, then `drive.ts r sigma exec --provider openai hello`:
  the fake turns the token down with a 401, sigma refreshes once, the fake
  refuses the refresh, and the run exits 1 with
  `the ChatGPT sign-in expired; sign in again (token refresh failed (400: invalid_grant))`.
  `fake-openai.ndjson` holds only request 1, `as recorded`: the recording's
  retry and its second prompt are never asked. `drive.ts r rpc providers/list '{}'`
  lists `openai` as `"status": "signed_out"` with that message.
- **Credential command.** `drive.ts r up --fake-openai text_answer,text_answer,text_answer`,
  then `rm /tmp/sigma-verify/r/home/auth/openai.json` and write
  `/tmp/sigma-verify/r/token.sh`, made executable:

  ```sh
  #!/bin/sh
  echo run >> /tmp/sigma-verify/r/evidence/token-runs
  printf '{"access_token": "x.e30.y", "expires_at_ms": %s}\n' "$(cat /tmp/sigma-verify/r/expires)"
  ```

  with `/tmp/sigma-verify/r/expires` holding `0`, and
  `/tmp/sigma-verify/r/home/config.toml`:

  ```toml
  [providers.openai]
  driver = "openai"
  credential_command = ["/tmp/sigma-verify/r/token.sh"]
  ```

  `drive.ts r serve`, `drive.ts r client`, and
  `drive.ts r rpc providers/list '{}'`: `openai` is `"status": "ready"`
  with `"signIn": []`. `drive.ts r sigma exec --provider openai hello`:
  exit 0, `Hello there`. Write `99999999999999` to `expires`, take the
  id from `drive.ts r rpc conversation/list` and run
  `drive.ts r sigma exec --conversation <id> again` twice: exit 0 each. The
  token is expired at the first exec, so the second asks the command again,
  and the third uses the token it got: `evidence/token-runs` grows by one
  line for the second and none for the third.
  `ls /tmp/sigma-verify/r/home/auth` shows no `openai.json`.
  `drive.ts r sigma login openai` and `drive.ts r sigma logout openai`:
  exit 1, stderr
  ``this provider's credential comes from its credential_command, `/tmp/sigma-verify/r/token.sh`, so sigma does not sign it in or out``.
  Replace the script's `printf` line with
  `echo 'no openai account is enrolled' >&2; exit 3`, run
  `drive.ts r rpc server/stop`, `drive.ts r serve`, and
  `drive.ts r sigma exec --provider openai hi`: exit 1, stderr
  `` `/tmp/sigma-verify/r/token.sh` failed (exit 3): no openai account is enrolled ``,
  and `providers/list` shows `openai` `signed_out` with that message.

- **Signed out.** `drive.ts r up`, then
  `drive.ts r sigma exec --provider openai hi`. Exit 1, stderr
  `not signed in to ChatGPT: could not read /tmp/sigma-verify/r/home/auth/openai.json: ...`.
  The same failure in a timeline print is in [Providers](./providers.md).
- **Invalid.** In the same run, `mkdir -p /tmp/sigma-verify/r/home/auth`,
  write `{"nope": 1}` to `/tmp/sigma-verify/r/home/auth/openai.json` and run
  the same: exit 1, stderr
  `/tmp/sigma-verify/r/home/auth/openai.json is not valid`.
- **Expired, live.** Write
  `{"client_id": "oaiapp_x", "access_token": "x.e30.y", "refresh_token": "stale", "expires_at_ms": 0}`
  to that file and run the same: exit 1, stderr
  `the ChatGPT sign-in expired; sign in again (token refresh failed (401: Could not validate your token. Please try signing in again.))`.
  `drive.ts r rpc providers/list '{}'` then shows `openai` as
  `"status": "signed_out"` with that message. Run
  `drive.ts r rpc server/stop`, set `"expires_at_ms": 99999999999999`, and
  run the same: ChatGPT turns the token down, Sigma refreshes once, and the
  run fails with the same message.

## Contexts

- **SSH.** Sign-in prints the address; the person pastes back the
  `127.0.0.1` address their browser ended on.

## Tests

Provider, `packages/sigma/test/openai.test.ts`:

- openai-answer, telemetry-identity: a ChatGPT answer is committed, asked for at the Responses API with the person's own token and the conversation's cache key
- openai-answer: a recorded ChatGPT exchange replays into the same answer
- openai-tools: sigma offers its tools, runs the call the model asks for and sends back the result
- openai-tools, telemetry-identity: a call the person denies reaches the model as denied, and the answer names who gave it
- openai-refresh: a turned-down token is refreshed once, saved, and used from then on
- openai-failed: a cut stream, a reached usage limit and an empty error each end the run with the reason
- openai-failed, run-error-classes: a response that failed on ChatGPT's side is tried again, and the next answer is the run's
- openai-signed-out, provider-signed-out: a conversation with ChatGPT before signing in says how to fix it
- openai-answer: an answer whose CRLF event separators arrive split across reads is read whole
- openai-model: the conversation's model and effort reach ChatGPT
- openai-instructions, agents-md, skills-found, skills-nearest, skills-frontmatter: ChatGPT is told its working directory, the AGENTS.md files from home down to it, and the skills it can use, the person's ~/.agents/skills last
- openai-instructions: every tool ChatGPT's instructions name is one its request offers, by the same name
- code-mode-models, openai-code-mode, codemode-grammar, codemode-tool: a model ChatGPT marks code-mode-only is offered codemode alone, writes raw JavaScript for it, and gets the script's result
- openai-invalid: a sign-in file that is not one fails the run, naming the file
- openai-expired: a sign-in whose refresh is turned down fails the run and lists ChatGPT signed out, saying why
- openai-expired, run-retry-live: a refresh ChatGPT could not answer is tried again, and is not read as signed out
- openai-credential-command: a provider whose credential_command prints its token is answered with that token, asks again once it has expired, and keeps no sign-in
- openai-credential-command, signin-signed-out-end: a credential_command that fails or prints something else ends the run signed out with its first line on stderr, until it answers again
- openai-credential-command, signin-signed-out-end: a token ChatGPT turns down is asked for again, and while the command still prints it no run sends it and the provider is listed signed out
- openai-credential-command, signin-cannot: signing in to or out of a provider whose credential_command supplies its token is refused, saying so, and a provider without one still signs in

Stack, `packages/sigma/test/stack.test.ts`:

- openai-new-model, openai-models: a fresh home's first run on a model ChatGPT lists and sigma's list lacks is answered, and one ChatGPT doesn't list ends no_model

Provider, `packages/sigma/test/providers.test.ts`:

- signin-browser, openai-sign-in: signing in through a browser saves the tokens for this user only and names the account
- openai-models: OpenAI's models come from ChatGPT, and the saved list answers when ChatGPT can't

Package, `packages/models/test/chatgpt.test.ts`:

- openai-grammar-tools: a grammar tool is offered as a custom tool, its raw input arrives as its one argument and goes back raw, even after the tool changes
- openai-grammar-tools: a grammar call's input streams as JSON argument text, as a function call's does, so its arguments show while the model writes them

## Gotchas

- The server reads the sign-in file on every request, so a changed file
  needs no server restart.
- A run on a model the list sigma has lacks needs ChatGPT's list, so when
  the sign-in fails or ChatGPT can't be reached, it ends
  `Model openai/<model> is not available` rather than saying why; the next
  run asks again.
- A `credential_command` runs in the server's environment and working
  directory, and the server holds its token in memory until `expires_at_ms`:
  a command that would now print another token is asked only then, after
  ChatGPT turns the token down, or by a new server.
- Sigma gives a `credential_command` no time limit, as it gives ChatGPT's own
  requests none: one that never ends holds the provider's runs and
  `providers/list` until the request waiting on it is interrupted.
- Removing `credential_command` makes the provider read `auth/<id>.json`
  again, so it is signed out until someone signs it in.
- A refresh may rotate the refresh token, leaving the copy the sign-in came
  from stale. `down` writes a refreshed `--openai-kept` or `--openai-auth` sign-in back to its
  file; a sign-in copied in by hand must be copied back by hand.
- A refresh turned down keeps the provider listed signed out, even after the
  file changes, until the next sign-in, a ChatGPT request that succeeds, or a
  new server.
- `fake-openai.ndjson` logs requests for answers, not token refreshes: a
  refresh shows as the changed `auth/openai.json`.
- The fake ChatGPT proves what sigma does with a 401 and a refresh answer,
  not that ChatGPT's token service accepts sigma's refresh, nor ChatGPT's
  own model list; those are in the next section.
- A prompt sent while a run works waits for the run to end, unless it is
  sent with `steer`, which reaches the run at its next step.
- ChatGPT's context-window error compacts the conversation and the request
  goes again (`compaction-overflow`). The error is recorded from gpt-6-luna:
  an SSE `error` event with `code: "context_length_exceeded"`, then
  `response.failed`.
- A tool with a grammar (`constrainedSampling`) is offered as a custom tool,
  and its call's raw input fills the tool's one string parameter
  (`openai-grammar-tools`).
- `instructions` are sigma's own, which name its tools as it offers them
  (`read`, `grep`, `glob`, `write`, `edit`, `apply_patch`, `bash`, and the
  skill list says to `read` a `SKILL.md`), then the transcript's system
  prompt: the `workspace` section (the working directory, the `AGENTS.md`
  files and the skill list, read again before each request), then the
  instructions the conversation started with, wrapped in `<instructions>`
  tags. Both are committed as a `pi.system` entry, so every client sees what
  ChatGPT was told, and a changed `AGENTS.md` shows as a new one. Only the
  conversation's first `pi.system` entry (or the first after a compaction)
  is `instructions`: each later one is sent where it stands in the
  transcript, as a `developer` message saying which section changed, so the
  front of the request stays the same (`cache-instructions-change` in
  [Prompt cache](./prompt-cache.md)). A skill a
  message names is attached: its `SKILL.md`, read when the message is placed,
  follows the message's text in `<skill>` tags, and the `sigma.user` entry's
  data holds `skills`.

## With a real account

Needs a ChatGPT sign-in kept for verification, made once as SKILL.md's
[Real accounts](../SKILL.md#real-accounts) says (making it needs a person at
a browser). Run every step in one run started with
`drive.ts r up --openai-kept`, and run **Refresh** last, since it
rotates the sign-in; `down` writes the rotated one back. First check:
`drive.ts r serve` and `drive.ts r rpc providers/list '{}'` list `openai`
as `"status": "ready"` with your account. Otherwise stop and report what it
shows. Before a later `rpc` or `watch`, if `drive.ts r doctor` shows
`none running`, run `drive.ts r serve` again. Save `evidence/` and the
steps' timeline prints.

- **Answer and tools.** `drive.ts r client`, then
  `drive.ts r rpc conversation/start '{"cwd": "/tmp", "author": {"id": "ada", "name": "ada"}, "provider": "openai"}'`,
  which names the conversation `<id>`. Run
  `drive.ts r say <id> 'Say hello in five words.'` and
  `drive.ts r timeline <id> --until idle --timeout 120000 --save answered.timeline.txt`:
  a `sigma:` row with ChatGPT's answer. Then run
  `drive.ts r say <id> 'Use the bash tool to run exactly: echo approved  Then reply with its output.'`,
  `drive.ts r allow <id> --timeout 120000` and
  `drive.ts r timeline <id> --until idle --timeout 120000 --unfolded --save tools.timeline.txt`:
  `▸ bash(echo approved) · done · allowed by ada` and `approved`.
  `drive.ts r watch <id> --save real` keeps the view. `drive.ts r client-stop`.
- **Exec.** `drive.ts r sigma exec --provider openai 'Use the bash tool to run exactly: echo approved  Then reply with its output.'`:
  exit 0, stderr `› bash(echo approved)` and
  `denied bash(echo approved): exec cannot ask, pass --auto to allow calls`,
  and the answer says the call was not allowed. The same with `--auto`
  after `exec`: exit 0, no denial, and the answer holds `approved`.
- **Models.** `drive.ts r rpc models/list '{}'`: `openai`'s models as
  ChatGPT lists them today, and
  `/tmp/sigma-verify/r/home/cache/openai-models.json` holds the same
  slugs. Copy that file into `evidence/`.
- **Default model.** On a run whose `home/cache` is empty,
  `drive.ts r sigma exec --provider openai 'Reply with exactly: pelican'`:
  exit 0, stdout `pelican`, and `drive.ts r rpc conversation/list` shows it
  on the `defaultModel` that `models/list` reports, the first model in
  `cache/openai-models.json` by `priority` whose `visibility` is `list`.
- **Model.** Pick an `openai` model other than the `defaultModel` from that list,
  and one of its `efforts`. If `cache/openai-models.json` gives it
  `"tool_mode":"code_mode_only"`, it answers through the `codemode` tool, as
  [Code mode](./code-mode.md) says. Run
  `drive.ts r sigma exec --provider openai --model <model> --effort <effort> 'Say hello in five words.'`:
  exit 0 and an answer. `drive.ts r rpc conversation/list` holds a
  conversation whose `model` is `openai`, that model and that effort;
  `drive.ts r watch <its id> --save model` keeps its view.
- **New model.** When ChatGPT lists a model that
  `packages/models/src/chatgpt/models.json` lacks, start a fresh run signed
  in as **Credential command** below says, and with no `models/list` first run
  `drive.ts r sigma exec --provider openai --model <that model> 'Reply with exactly: pelican'`:
  exit 0, `pelican`, and `cache/openai-models.json` now exists. Before the
  change that made this work it ended `Model openai/<model> is not available`.
  When the shipped list has every model ChatGPT lists, this step can't be
  driven.
- **Credential command.** With `test-accounts` on PATH and a ChatGPT
  account enrolled in it, start a fresh run with `drive.ts r up` (no
  sign-in) and write `/tmp/sigma-verify/r/home/config.toml`:

  ```toml
  [providers.openai]
  driver = "openai"
  credential_command = ["test-accounts", "token", "openai"]
  ```

  `drive.ts r sigma exec --provider openai 'Reply with exactly: pelican'`:
  exit 0, `pelican`. `test-accounts token openai | jq .expires_at_ms`
  names when the token expires; after that time, the same in
  `drive.ts r sigma exec --conversation <id> ...` answers again, on the
  next token. `/tmp/sigma-verify/r/home/auth/openai.json` never exists.
  Never sign this provider out: the account is shared.

- **Refresh.** Set `expires_at_ms` in
  `/tmp/sigma-verify/r/home/auth/openai.json` to `0`, then
  `drive.ts r sigma exec --provider openai hi`: exit 0, and the file holds a
  new `access_token` and an `expires_at_ms` in the future.
  `drive.ts r down` writes it back to your file.
