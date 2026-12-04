# Providers

Each conversation's model names a provider: `claude`, `openai` and `agy`
always exist, and `config.toml` in the home adds more, each with its own sign-in.
A conversation takes the provider named with `--provider`, or `provider` on
`conversation/start`, else the default model's, as [Models](./models.md) says.
Sigma refuses a provider it does not know before any conversation starts. A
provider that cannot run, such as one whose sign-in is missing, ends the run
failed with a message saying why, in every client.

## Sub-features

- `provider-choose` starts a conversation with `--provider <name>` on
  `exec`, or `provider` on `conversation/start`.
- `provider-default` starts with the default model's provider when none is
  named: the project's, the home's, the one chosen last, then Claude, or the
  scripted provider when `SIGMA_MODEL_SCRIPT` is set.
- `provider-unknown` refuses an unknown provider by name, exit 1.
- `provider-signed-out` ends a run failed with the provider's sign-in error.
- `provider-config` adds the providers `config.toml` names under
  `[providers.<id>]`, with `driver = "claude"`, `"openai"` or `"agy"`, beside the
  built-in ones; each lists, signs in and starts conversations on its own. An
  `openai` one may set `credential_command` instead of signing in, in
  [OpenAI](./openai.md).
- `provider-name` names each provider in `providers/list` with what people
  see it called: `Claude`, `ChatGPT`, `agy` or `Script`, its driver's name,
  unless its `[providers.<id>]` table sets `name`.
- `provider-binary` runs a Claude provider's Claude Code from `binary`,
  with `env` added to its environment and `args` added to each run's command
  line; `SIGMA_CLAUDE` names the `claude` every Claude provider without a
  `binary` runs. An `agy` provider takes `binary`, `env` and `args` the same
  way, and `SIGMA_AGY` names the `agy` one without a `binary` runs. One that
  does not start is `unavailable`, saying why.
- `provider-config-invalid` refuses to serve a home whose `config.toml` does
  not read, naming the file and the field.
- `provider-claude`, `provider-openai` and `provider-agy` are the real
  journeys, in [Claude](./claude.md), [OpenAI](./openai.md) and
  [Gemini](./gemini.md); signing in is in
  [Sign-in](./sign-in.md).

## How to get to it

### People

- Run `sigma exec --provider <name> '<prompt>'`.
- Write `SIGMA_HOME/config.toml` with `[providers.<id>]` tables; the next server reads it. Set `SIGMA_CLAUDE` in the environment of the command that starts the server.

### Agents

- Run `sigma exec --provider <name> '<prompt>'`.
- Call `conversation/start` with `"provider": "<name>"`.
- Call `providers/list`. `conversation/list` shows the provider in each conversation's `model`, and a view's `pi.agent` in its `model`.
- Write `SIGMA_HOME/config.toml` with `[providers.<id>]` tables; the next server reads it. Set `SIGMA_CLAUDE` in the environment of the command that starts the server.

## Driving it with drive.ts

Preconditions:

- A fresh run made with `drive.ts r up`, with no script; its Claude is the
  fake playing `models`, signed in as `person@example.com · Claude Max`.
  `drive.ts` sets `SIGMA_MODEL_SCRIPT`, so the provider a conversation falls
  back to is `script`.
- No `auth/openai.json` in the run's home, which a fresh run never has.

- **Choose over the wire.** Run `drive.ts r serve`, then
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`:
  `"model": {"provider": "script", "model": "script"}`. Then
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp", "provider": "openai"}'`:
  `"model": {"provider": "openai", "model": "gpt-6.1-sol"}`, the provider's
  default model filled in: the first of the list sigma ships, with no sign-in. Run the first again: it now starts with `openai`,
  the provider chosen last.
- **Unknown over the wire.** Run
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp", "provider": "nope"}'`.
  It exits 1 with an `error` whose data holds
  `{"_tag": "UnknownProvider", "provider": "nope"}`, and
  `rpc conversation/list` shows no new conversation.
- **Unknown from the CLI.** Run `drive.ts r sigma exec --provider nope hi`:
  exit 1, empty stdout, stderr `sigma has no provider named nope`.
- **Signed out, exec.** Run `drive.ts r sigma exec --provider openai hi`.
  Exit 1, empty stdout, stderr
  `not signed in to ChatGPT: could not read /tmp/sigma-verify/r/home/auth/openai.json: ...`.
  `rpc conversation/list` shows the conversation with
  `"model": {"provider": "openai", "model": "gpt-6.1-sol"}`.
- **Signed out, timeline.** In a fresh run made the same way, run
  `drive.ts r serve`, `drive.ts r client` and
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp", "provider": "openai"}'`,
  which names the conversation `<id>`. Run `drive.ts r say <id> hi`, then
  `drive.ts r timeline <id> --until idle --save signed-out.timeline.txt`:
  `ada: hi`, then
  `✗ failed: not signed in to ChatGPT: could not read /tmp/sigma-verify/r/home/auth/openai.json: ...`,
  over `── idle · openai gpt-6.1-sol`.
- **Signed in.** In a fresh run made with
  `drive.ts r up --fake-openai text_answer`, run
  `drive.ts r sigma exec --provider openai hello`: stdout `Hello there`, exit
  0, and the request in `evidence/fake-openai.ndjson` is `as recorded`.
  `rpc providers/list '{}'` shows `openai` `ready` as
  `ada@example.com · ChatGPT Plus`. In another fresh run made with
  `drive.ts r up --fake-claude text`, run
  `drive.ts r sigma exec --provider claude 'Reply with exactly: fixture text ok'`:
  stdout `fixture text ok`, exit 0, and `rpc conversation/list` shows
  `"model": {"provider": "claude"}`.
- **Config.** In a fresh run made with `drive.ts r up`, before anything starts the server, write
  `/tmp/sigma-verify/r/home/config.toml`:

  ```toml
  [providers.openai-work]
  driver = "openai"

  [providers.claude-alt]
  driver = "claude"
  name = "Claude at work"
  config_dir = "/tmp/sigma-verify/r/claude-alt"
  ```

  Run `drive.ts r serve`, `drive.ts r client` and
  `drive.ts r rpc providers/list '{}'`: `script`,
  `claude`, `openai`, `openai-work` and `claude-alt`, each with its `driver`,
  `signIn` and `health`, and its `name`: `Script`, `Claude`, `ChatGPT`,
  `ChatGPT` and `Claude at work`. `openai-work` is `signed_out`; `claude` and
  `claude-alt` are `ready`. Run
  `drive.ts r sigma exec --provider openai-work hi`: exit 1, stderr
  `not signed in to ChatGPT: could not read /tmp/sigma-verify/r/home/auth/openai-work.json: ...`.
  Run
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`:
  `"provider": "openai-work"`, the provider chosen last. Add
  `default_model = { provider = "openai-work", model = "gpt-5.5", effort = "high" }`
  at the file's top, run `drive.ts r rpc server/stop` and `drive.ts r serve`,
  and `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`
  answers `"model": {"provider": "openai-work", "model": "gpt-5.5", "effort": "high"}`.

- **Binary, env and args.** In a fresh run made with
  `drive.ts r up --fake-claude text`, before anything starts the server,
  write `/tmp/sigma-verify/r/home/config.toml`:

  ```toml
  [providers.claude-alt]
  driver = "claude"
  env = { FAKE_CLAUDE_DIR = "/tmp/sigma-verify/r/evidence/claude-alt" }
  args = ["--add-dir", "/tmp"]

  [providers.claude-gone]
  driver = "claude"
  binary = "/tmp/sigma-verify/r/no-claude"
  ```

  Run `drive.ts r serve` and `drive.ts r rpc providers/list '{}'`:
  `claude-alt` is `ready`, and `claude-gone` is `unavailable` with
  `Claude Code native binary not found at /tmp/sigma-verify/r/no-claude. ...; install Claude Code or set its binary`.
  Run
  `drive.ts r sigma exec --provider claude-alt 'Reply with exactly: fixture text ok'`:
  stdout `fixture text ok`, exit 0. `evidence/claude-alt/log.ndjson`, where
  `env` sent the fake's log, holds that provider's probe and its spawn,
  whose `argv` has `"--add-dir","/tmp"`; the probe's has not.
  `evidence/fake-claude/log.ndjson` holds only the `claude` provider's probe.

- **SIGMA_CLAUDE.** In a fresh run made with `drive.ts r up --real-claude`,
  run `SIGMA_CLAUDE=/tmp/sigma-verify/r/no-claude drive.ts r serve` and
  `drive.ts r rpc providers/list '{}'`: `claude` is `unavailable` with the
  same message as `claude-gone` above, so no Claude Code ran. In every run
  without `--real-claude`, `drive.ts` points `SIGMA_CLAUDE` at the fake,
  which is why `claude` is `ready` as `person@example.com · Claude Max`.
- **Invalid config.** In a fresh run, write `[providers.gem]` and
  `driver = "gemini"` to that file and run `drive.ts r sigma serve`: exit 1,
  stderr `/tmp/sigma-verify/r/home/config.toml: Expected "claude" | "openai"`
  and `at ["providers"]["gem"]["driver"]`. Run `drive.ts r sigma exec hi`:
  exit 1, empty stdout, and the same stderr from the server it tried to start.

## Contexts

- **Server restart.** The server reads `config.toml` and its environment when it starts.

## Tests

Stack, `packages/sigma/test/stack.test.ts`:

- provider-default: a conversation that names no provider and has no default model starts on Claude, or on the scripted provider when SIGMA_MODEL_SCRIPT is set
- provider-choose, model-flags: sigma exec starts on the provider, model and effort it names
- provider-unknown, model-flags: sigma exec refuses a provider or an effort sigma does not have
- provider-config-invalid: sigma exec says why the server it started refused the home's config.toml
- provider-config-invalid: a server refuses to start on a config.toml that does not read, and says why
- provider-binary: sigma exec runs a Claude provider's binary from config.toml, with its env and args

Provider, `packages/sigma/test/openai.test.ts`:

- openai-signed-out, provider-signed-out: a conversation with ChatGPT before signing in says how to fix it

Provider, `packages/sigma/test/claude.test.ts`:

- claude-answer, provider-claude: Claude's answer through Claude Code is committed as sigma's message

Provider, `packages/sigma/test/providers.test.ts`:

- provider-config, provider-name, signin-status, model-list, ephemeral-listed: two instances of one provider each list, under their names, and report their health and their models
- provider-unknown, model-flags: a conversation starts on the model and effort it names, and sigma refuses a provider or effort it does not have
- provider-binary: a Claude provider whose binary is missing is unavailable, saying where it looked

## Gotchas

- The provider runs in the server, with the server's environment and sign-ins.
  A sign-in or `config.toml` changed after the server started reaches it only
  after `rpc server/stop`; the next client starts a new server.
- The provider chosen last becomes the default, so name `--provider` when a
  journey needs a particular one, and check the default before naming any.
- Listing providers starts Claude Code once per Claude provider to ask how it is signed in, without asking Claude
  anything. Every run but a `--real-claude` one starts the fake. The `models`
  recording answers one such probe, so with two Claude providers one names
  `person@example.com · Claude Max` and the other shows only `ready`.
- The scripted provider's steps are shared by every conversation of a server
  that uses it, and start over when the server restarts.
- A conversation keeps its provider until someone switches its model;
  `sigma exec --conversation <id> --provider <name>` on one that exists does
  not change it.
- `drive.ts` always sets `SIGMA_MODEL_SCRIPT`, so it cannot show Claude as the
  last default; name `--provider claude` instead.

## With a real account

Proves that providers from `config.toml` answer on their own accounts. Follow
the skill's [Real accounts](../SKILL.md#real-accounts), and keep `evidence/`.

- **Claude from config.** In a run made with `drive.ts r up --real-claude`,
  write `[providers.claude-own]` with `driver = "claude"` and
  `args = ["--add-dir", "/tmp/sigma-verify/r"]` to the home's
  `config.toml`. Run `drive.ts r serve` and
  `drive.ts r rpc providers/list '{}' --timeout 60000`: `claude` and
  `claude-own` are both `ready`; otherwise stop and report what it shows. Run
  `drive.ts r sigma exec --provider claude-own 'Reply with one word: ok'`:
  stdout `ok`, exit 0.
- **openai-work from a saved sign-in.** In a run made with plain
  `drive.ts r2 up`, write `/tmp/sigma-verify/r2/home/config.toml`:

  ```toml
  [providers.openai-work]
  driver = "openai"
  ```

  Copy your ChatGPT sign-in to
  `/tmp/sigma-verify/r2/home/auth/openai-work.json` with mode 0600
  (`--openai-auth` only fills `auth/openai.json`). Run
  `drive.ts r2 serve` and `drive.ts r2 rpc providers/list '{}'`:
  `openai-work` is `ready` with your account and `openai` is `signed_out`.
  `drive.ts r2 sigma exec --provider openai-work 'Reply with one word: ok'`
  prints `ok`, and `drive.ts r2 sigma exec --provider openai hi` still fails
  `not signed in to ChatGPT`. `down` does not write this file back: before
  `drive.ts r2 down`, copy it over your saved sign-in if it changed.

- **openai-work sign-in (needs a person).** In that run, after
  `drive.ts r2 sigma logout openai-work`, start
  `drive.ts r2 sigma login openai-work &` and run
  `drive.ts r2 watch-auth --until waiting --timeout 20000`: the person opens
  its `browser` interaction's `url` and allows Sigma, and answers the flow
  as [Sign-in](./sign-in.md)'s **ChatGPT, pasted** says when their browser is
  on another machine.
  `drive.ts r2 watch-auth --until succeeded --timeout 300000` ends with
  `"message": "<email> · ChatGPT <plan>"`, and the login prints
  `signed in to openai-work as <email> · ChatGPT <plan>`, exit 0.
  `auth/openai-work.json` exists beside no `auth/openai.json`.
- **claude-alt sign-in (needs a person).** In a run made with
  `drive.ts r3 up --real-claude`, write `/tmp/sigma-verify/r3/home/config.toml`
  before anything starts the server:

  ```toml
  [providers.claude-alt]
  driver = "claude"
  config_dir = "/tmp/sigma-verify/r3/claude-alt"
  ```

  Run `drive.ts r3 serve` and
  `drive.ts r3 rpc providers/list '{}' --timeout 60000`:
  `claude-alt` is `signed_out`, its login kept in the empty
  `/tmp/sigma-verify/r3/claude-alt`. Claude Code's sign-in needs a terminal,
  which `drive.ts r3 sigma` does not give it: the person runs, in a terminal
  on this machine, from the checkout,
  `SIGMA_HOME=/tmp/sigma-verify/r3/home bun packages/sigma/src/main.ts login claude-alt`
  and finishes Claude Code's sign-in. It prints `signed in to claude-alt`
  (with `as <account>` when Claude Code names one),
  `/tmp/sigma-verify/r3/claude-alt` holds that login, and `providers/list`
  shows `claude-alt` `ready` while `claude` stays `ready`. Where
  Claude Code is signed in by its environment, as in a cloud session that runs sigma,
  `claude-alt` is `ready` from the start and there is nothing to sign in to;
  report that instead.

Save the `sigma` outputs and `providers/list` in `evidence/`.
