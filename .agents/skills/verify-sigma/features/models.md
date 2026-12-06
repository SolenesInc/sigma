# Models

A conversation's model is a provider, a model and a reasoning effort. A new
conversation takes `--provider`, `--model` and `--effort`, else the
`default_model` of the nearest `.sigma/config.toml` above its directory (read
on its target, for a conversation on one), then
of `SIGMA_HOME/config.toml`, then the model chosen last. `models/list` lists
every provider's models and their efforts; switching with
`conversation/select_model` is a `model_changed` entry every client sees, the
timeline's state names the model, and it takes effect from the next run.
Switching providers keeps the conversation.

## Sub-features

- `model-list` lists each provider's models, best first, with their efforts:
  Claude Code's models and `its own choice`, `agy`'s with its thinking levels
  from `agy`, ChatGPT's from ChatGPT, else the
  list it sent last, else the one sigma ships.
- `model-flags` starts a conversation with `--model` and `--effort` on
  `exec`, or `model` and `effort` on `conversation/start`. A model
  named without a provider goes to the default model's provider.
- `model-default` takes the project's `default_model`, then the home's, then
  the model chosen last, by a start or a switch.
- `model-switch` switches with `conversation/select_model`, commits a `model_changed`
  entry shown as `◆ <name> switched to <provider> · <model> · <effort>`, and
  refuses a provider sigma does not have.
- `model-status` names the conversation's model in the timeline's state, such
  as `── idle · claude sonnet low`, from its start and after every switch, for
  every client.
- `model-switch-provider` keeps the conversation across providers: the new
  provider is told what was said.

## How to get to it

### People

- Run `sigma exec --model <model> --effort <effort> '<prompt>'`, with `--provider`.
- Write `default_model = { provider = "...", model = "...", effort = "..." }` in `SIGMA_HOME/config.toml` or a project's `.sigma/config.toml`.

### Agents

- Run the same flags on `sigma exec`.
- Call `models/list`, `conversation/start` with `model` and `effort`, and `conversation/select_model`.

## Driving it with drive.ts

Preconditions:

- A fresh run with no script, `drive.ts r up`. Its Claude is the recorded
  fake `models`, so the Claude lines come from a recorded Claude Code probe
  instead of any real `claude` on the machine.
- **Switch providers** uses `--fake-claude text` or `--fake-openai text_answer`
  instead, as it says.

- **List.** Run `drive.ts r serve`, `drive.ts r client` and
  `drive.ts r rpc models/list '{}'`: one
  entry per provider. `script` has `"defaultModel": "script"` and the models
  `script` and `script-code-mode` ("Script in code mode"); `claude` has
  no `defaultModel` and Claude Code's models, `sonnet`, `fable`, `opus` and
  `haiku`, each with `"efforts": ["low", "medium", "high", "xhigh", "max"]`;
  `openai` has `"defaultModel": "gpt-6.2-sol"`, the first of the list sigma
  ships, from `gpt-6.2-sol` to `gpt-5.6-luna`, with `efforts` and a `defaultEffort`.
- **Pick.** Run
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`,
  which names the conversation `<id>`; `drive.ts r timeline <id>`'s state line
  reads `── idle · script script`. Run
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "ada", "name": "ada"}, "selection": {"provider": "claude", "model": "sonnet", "effort": "low"}}'`
  and `drive.ts r timeline <id> --save switched.timeline.txt`:
  `◆ ada switched to claude · sonnet · low` over `── idle · claude sonnet low`.
  `drive.ts r watch <id> --save switched` shows one `model_changed` entry
  `{"author": {"id": "ada", "name": "ada"}, "selection": {"provider": "claude", "model": "sonnet", "effort": "low"}}`,
  and the view's `agent` holds that model as
  `"model": {"provider": "claude", "modelId": "sonnet"}` with the effort as
  `thinkingLevel`. `drive.ts r rpc conversation/list` shows the same
  selection.
- **Switch over the wire.** On the conversation of **Pick**, run
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "bo", "name": "bo"}, "selection": {"provider": "claude", "model": "opus", "effort": "max"}}'`:
  `"result": null`, and
  `drive.ts r timeline <id> --save bo.timeline.txt` shows
  `◆ bo switched to claude · opus · max` over `── idle · claude opus max`.
  With `"selection": {"provider": "nope"}` it exits 1 with `UnknownProvider`
  and commits nothing; with `"conversation": "nope"` the error is
  `NoSuchConversation`.
- **Flags.** `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp", "provider": "openai", "effort": "low"}'`
  answers `"model": {"provider": "openai", "model": "gpt-5.5", "effort": "low"}`,
  the provider's default model filled in. `'{"cwd": "/tmp", "effort": "loud"}'`
  fails `UnknownEffort` with the efforts sigma knows, `minimal` to `max`.
  `drive.ts r sigma exec --effort lots hi` exits 1 with
  `sigma knows no effort named lots; it knows minimal, low, medium, high, xhigh, max`.
- **Chosen last.** In a fresh run, `drive.ts r serve`, then
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'` answers a
  `conversation` and `"model": {"provider": "script", "model": "script"}`.
  After a start or a switch to `{"provider": "openai", "effort": "low"}`, the
  same call answers `{"provider": "openai", "model": "gpt-5.5", "effort": "low"}`,
  and `'{"cwd": "/tmp", "effort": "high"}'` answers
  `{"provider": "openai", "model": "gpt-5.5", "effort": "high"}`. The choice
  outlives the server: start one with `"provider": "claude", "model": "opus"`, run
  `drive.ts r kill-server` and `drive.ts r serve`, and
  `'{"cwd": "/tmp"}'` answers `{"provider": "claude", "model": "opus"}`.
- **Defaults from config.** In a fresh run, before the server starts, write
  `default_model = { provider = "openai", model = "gpt-5.5", effort = "high" }`
  to `/tmp/sigma-verify/r/home/config.toml`, and
  `default_model = { provider = "script", effort = "low" }` to
  `/tmp/sigma-verify/r/project/.sigma/config.toml`, and make
  `/tmp/sigma-verify/r/project/src`. Run `drive.ts r serve`, then
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`:
  `{"provider": "openai", "model": "gpt-5.5", "effort": "high"}`;
  `'{"cwd": "/tmp/sigma-verify/r/project/src"}'`:
  `{"provider": "script", "model": "script", "effort": "low"}`;
  `'{"cwd": "/tmp", "model": "gpt-other"}'`:
  `{"provider": "openai", "model": "gpt-other"}`.
- **Switch providers.** `drive.ts r up --fake-claude text`, run
  `drive.ts r sigma exec --provider script 'The code word is pelican.'`, take
  the conversation's id from `drive.ts r rpc conversation/list`, run
  `drive.ts r rpc conversation/select_model '{"conversation": "<id>", "author": {"id": "bo", "name": "bo"}, "selection": {"provider": "claude", "model": "haiku"}}'`,
  then
  `drive.ts r sigma exec --conversation <id> 'What code word did I give you earlier in this conversation? Reply with the word only.'`:
  exit 0. The `text` recording stands in for Claude Code here: its user sent
  only `Reply with exactly: fixture text ok`, so the spawn departs from it,
  and stdout is the recording's `fixture text ok`, not `pelican`. Judge what
  sigma sent: `evidence/fake-claude/log.ndjson` shows Claude Code spawned
  with `--model=haiku` and sent one user message of one text: the record
  holding `The code word is pelican.` from the person who ran `exec` and
  `You said: The code word is pelican.` from the assistant, then the question
  as `<new_message>`, as `claude-session-gone` in [Claude](./claude.md) tells it.
  `drive.ts r timeline <id> --save switched.timeline.txt` shows
  `◆ bo switched to claude · haiku` between the runs, over
  `── idle · claude haiku`. To OpenAI: `drive.ts r up --fake-openai text_answer`, the
  same first `exec`, a switch to `{"provider": "openai", "model": "gpt-5.5"}`,
  then `drive.ts r sigma exec --conversation <id> hello`: `Hello there`. The
  request in `fake-openai.ndjson` is `differs`, since the recording held one
  prompt with no history: its `input` carries the first exchange,
  `The code word is pelican.` and `You said: The code word is pelican.`,
  before `hello`.

## Contexts

- **Provider.** A switch to OpenAI sends the whole transcript. A switch to Claude tells a new Claude Code session the whole context as a labeled record, as `claude-session-gone` in [Claude](./claude.md) says.
- **Second client.** A switch is an entry everyone sees, and applies from the next run.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- model-switch, model-switch-provider: switching a conversation's model is recorded with who switched it, and the next run answers on it
- model-switch: a switch made while a run works is recorded at once and answers from the next run, not mid-run

Wire, `packages/sigma/test/timeline.test.ts`:

- model-status: a client reads the conversation's model from its start, and the model a person switched it to

Stack, `packages/sigma/test/stack.test.ts`:

- provider-choose, model-flags: sigma exec starts on the provider, model and effort it names
- provider-unknown, model-flags: sigma exec refuses a provider or an effort sigma does not have

Provider, `packages/sigma/test/providers.test.ts`:

- provider-config, provider-name, signin-status, model-list, ephemeral-listed: two instances of one provider each list, under their names, and report their health and their models
- model-default: a new conversation takes the project's default model, else the home's, else the one chosen last, across a restart
- provider-unknown, model-flags: a conversation starts on the model and effort it names, and sigma refuses a provider or effort it does not have

## Gotchas

- Sigma does not check a model or effort against the list when a
  conversation starts or switches; `--model haiku` with no provider goes to
  the default model's provider, whatever it is. An effort must still be one
  sigma knows, `minimal` to `max`.
- The model chosen last is per home, so one journey's choice is the next
  one's default; start from a fresh run or name `--provider`.

## With a real account

A recording proves what sigma sends; only a real provider proves it is
understood. Follow SKILL.md's [Real accounts](../SKILL.md#real-accounts).
Save `evidence/` with each run. Before a later `rpc`, if `drive.ts r doctor`
shows `none running`, run `drive.ts r serve` again.

- **To Claude.** `drive.ts r up --real-claude`. First check:
  `drive.ts r serve` and `drive.ts r rpc providers/list '{}' --timeout 60000`
  list `claude` as `"status": "ready"` with a version; otherwise stop and report what
  it shows. Run the three commands of **Switch providers**: the second
  `exec` exits 0 with stdout `pelican`. Run
  `drive.ts r timeline <id> --save switched.timeline.txt`: `◆ bo switched to claude · haiku`
  between the runs, and the answer `sigma: pelican`. The
  session lands in your own Claude Code configuration.
- **To ChatGPT.** In a new run, `drive.ts r up --openai-kept`.
  First check: `drive.ts r serve` and `drive.ts r rpc providers/list '{}'`
  list `openai` as `"status": "ready"` with your account; otherwise stop and
  report what it shows. Run the same first `exec` and question, switching to
  `{"provider": "openai"}` instead, its default model: stdout `pelican`.
  `drive.ts r rpc models/list '{}'` lists `openai`'s models as ChatGPT
  serves them today, the same slugs as
  `/tmp/sigma-verify/r/home/cache/openai-models.json`; copy that file into
  `evidence/`. `drive.ts r down` writes a refreshed sign-in back.
