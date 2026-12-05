# Sign-in

Every client sees how each provider is signed in, and any of them can start,
follow, answer or cancel a sign-in. ChatGPT signs in through OpenAI's
documented flow for open-source apps: a browser registers sigma by dynamic
registration, then calls back to 127.0.0.1, or a person pastes the address a
browser on another machine ended on. agy signs in with its own
`agy acp --login`, run by sigma with no terminal: the person opens its Google
link anywhere and pastes back the code. Claude Code signs in with its own
`claude auth login`, run in a terminal. `sigma login` and `sigma logout` do it
from a shell. A provider has at most one sign-in at a time, and every
connection sees it end as `succeeded`, `failed` or `cancelled`. A run that
fails because its provider is signed out ends with `reason: "signed_out"`, so
a client offers the sign-in again without reading the message.

## Sub-features

- `signin-status` lists each provider as `ready` with its account,
  `signed_out`, `unavailable` with why, or `not_installed` with whether
  sigma can install it (`canInstall`, see [Gemini](./gemini.md)), in
  `providers/list`.
- `signin-browser` shows the address to open, from `sigma login`, or as a
  `browser` interaction, and listens on `127.0.0.1`, on a free port its
  `redirect_uri` names, for the browser's answer. A first sign-in asks as
  `dynamic_agent_client` with `agent_name_hint=Sigma`; the answer names the
  client ChatGPT issued, which later sign-ins ask as, with `login_hint`.
- `signin-paste` takes the address a browser on another machine ended on,
  pasted into `sigma login`, or sent with `auth/respond`. One from another
  sign-in, such as an earlier try's, answers `{"accepted": false, "message":
"That address is from another sign-in; open the link again and paste the
address it ends on"}`, which `sigma login` prints, and the sign-in waits on.
- `signin-refused` answers a callback for another sign-in with 400, and fails
  a sign-in the browser refused with `ChatGPT refused the sign-in: <reason>`.
- `signin-paste-code` runs agy's own sign-in, `agy acp --login`, with no
  terminal: it shows agy's Google link as a `paste_code` interaction, from
  `sigma login agy` or `auth/watch`, and gives agy the code a person pastes
  into `sigma login` or sends as `code` with `auth/respond`.
- `signin-not-installed` refuses to start a sign-in to a provider whose
  program is not on the server's machine, saying so.
- `signin-signed-out-end` ends a run that failed because its provider is
  signed out with `reason: "signed_out"` and the provider on its `sigma.run_end`
  and on its end row: agy not signed in, Claude Code's `authentication_failed`,
  or a ChatGPT sign-in that is missing, from before sigma registered, or that
  ChatGPT turned down after a refresh.
- `signin-terminal` runs Claude Code's `claude auth login` in the terminal of
  `sigma login`, then checks how Claude Code is signed in and prints
  `signed in to <provider> as <account>`.
- `signin-cancel` ends a sign-in with `^C` in `sigma login` or `auth/cancel`
  from any connection, frees the callback port, and stops a Claude sign-in
  `sigma login` runs in its terminal; the login prints
  `signing in to <provider> was cancelled`, exit 1.
- `signin-shared` gives a second `auth/start` the sign-in already running, and
  shows every sign-in to every `auth/watch`.
- `signin-abandoned` ends a sign-in `cancelled` for every `auth/watch` once
  every connection that called `auth/start` for it has closed, as when
  `sigma login` is killed or attn's daemon restarts; one joined by a second
  `auth/start` lasts while either is open.
- `signout` signs out with `sigma logout <provider>` or `auth/logout`, cancels
  a sign-in still running for that provider, and tells every `auth/watch` with
  `"phase": "signed_out"`, so every client sees the provider signed out.
  ChatGPT's sign-out revokes the refresh token at ChatGPT and keeps sigma's
  registration (`client_id` and email) in `auth/<provider>.json`, and a
  second sign-out forgets it, so the next sign-in registers anew; a sign-in
  ChatGPT answers for another client, as for another account, keeps that one.
  agy's asks agy to log out. A sign-out that leaves the provider `ready` is
  refused with `CannotSignIn`, `<name> is still signed in` and, when the
  provider knows, what keeps it signed in, and tells no `auth/watch` it signed
  out: Claude Code signed in by its environment or by an Anthropic profile
  (`ANTHROPIC_CONFIG_DIR`, or `~/.config/anthropic`), which `claude auth
logout` does not clear.
- `signin-cannot` refuses an unknown provider, one with nothing to sign in to,
  and a method the provider does not offer. A ChatGPT provider whose
  `credential_command` supplies its token refuses both signing in and
  signing out, saying so.

## How to get to it

### People

- Run `sigma login <provider>` or `sigma logout <provider>`. `sigma login` prints the address to open, takes a pasted address or code on its input, and `^C` cancels it.

### Agents

- Call `providers/list`, `auth/start`, `auth/respond`, `auth/cancel`, `auth/logout`, and follow `auth/watch`.

## Driving it with drive.ts

Preconditions:

- A fresh run made with `drive.ts r up`, with no script; its Claude is the
  fake playing `models`. No step here reaches the real ChatGPT: the address a
  sign-in shows is only read, and its answers are made from it.
- For the Claude terminal steps, a fresh run made with
  `drive.ts r up --fake-claude terminal_sign_in`: its first probe finds
  Claude Code signed out, and its second finds `person@example.com`.

- **Status.** Run `drive.ts r serve` and `drive.ts r rpc providers/list '{}'`:
  `script` `ready`, `claude` `ready` with
  `"account": "person@example.com · Claude Max"`, `"signIn": ["terminal"]` and
  `"version": "2.1.310"`, `agy` with `"signIn": ["paste_code"]`, and `openai` with
  `"signIn": ["browser"]` and
  `"health": {"status": "signed_out", "message": "not signed in to ChatGPT", ...}`.
- **Browser, CLI.** Run `drive.ts r serve`, start
  `drive.ts r sigma login openai &` and run `drive.ts r watch-auth --until waiting`:
  a `browser` interaction whose `url` is the whole
  `https://auth.openai.com/api/accounts/authorize?client_id=dynamic_agent_client&agent_name_hint=Sigma&...`
  address; take `<state>` from its `state=` and `<port>` from its
  `redirect_uri`, `http://127.0.0.1:<port>/auth/callback`. Run
  `curl -s 'http://127.0.0.1:<port>/auth/callback?state=<state>&error=access_denied&error_description=pasted+refusal'`:
  the page says `pasted refusal`, and the login prints
  `Open this address to sign in:`, the address, the hint to paste the
  address the browser ends on, then
  `signing in to openai failed: ChatGPT refused the sign-in: pasted refusal`,
  exit 1.
- **Browser, wire.** Run `drive.ts r serve`,
  `drive.ts r rpc auth/start '{"provider": "openai"}' --hold`:
  `"phase": "starting"` and a `flow`. Run it again without `--hold`, a
  second caller that hangs up and leaves the sign-in to the held one: the same `flow`, now
  `"phase": "waiting"` with the `browser` interaction. Run
  `curl -s -w ' %{http_code}' 'http://127.0.0.1:<port>/auth/callback?code=x&state=forged'`:
  `This answer is for another sign-in.` and `400`. Run
  `drive.ts r watch-auth --until failed --save wire-refused &` and, once it
  prints the `waiting` state, `curl -s 'http://127.0.0.1:<port>/auth/callback?state=<state>&error=access_denied&error_description=the+person+said+no'`:
  the page says `the person said no`, and the watch ends with
  `ChatGPT refused the sign-in: the person said no`.
- **Paste, wire.** Start another sign-in with
  `drive.ts r rpc auth/start '{"provider": "openai", "method": "browser"}' --hold`,
  start `drive.ts r watch-auth --until failed --save paste-wire &`, take
  `<state>` from its `waiting` state. Send the same address with
  `state=earlier`: `{"accepted": false, "message": "That address is from
another sign-in; …"}`, and the watch stays `waiting`. Then
  `drive.ts r rpc auth/respond '{"provider": "openai", "flow": "<flow>", "response": {"_tag": "callback", "url": "<the refused address with this state>"}}'`:
  `{"accepted": true}`, and the watch ends with
  `ChatGPT refused the sign-in: pasted refusal`. The same call again answers
  `{"accepted": false}`.
- **Cancel, wire.** Start a sign-in, start
  `drive.ts r watch-auth --until cancelled --save cancelled &`, and run
  `drive.ts r rpc auth/cancel '{"provider": "openai", "flow": "<flow>"}'`:
  `{"accepted": true}`, the watch ends with `"phase": "cancelled"`, and its
  `<port>` refuses connections.
- **Abandoned, wire.** Start a sign-in with
  `drive.ts r rpc auth/start '{"provider": "openai"}' --hold`, start
  `drive.ts r watch-auth --until cancelled --save abandoned &`, and run
  `drive.ts r held-stop`, as a client that crashed hangs up: the watch ends
  with that `flow` `"phase": "cancelled"`, and its `<port>` refuses
  connections. A plain `drive.ts r rpc auth/start '{"provider": "openai"}'`
  hangs up once answered, so its sign-in shows `starting`, then `cancelled`.
- **Paste, faked.** In a fresh run made with
  `drive.ts r up --fake-openai text_answer --openai-signed-out --openai-refreshes 1`,
  run `drive.ts r serve`, start
  `drive.ts r watch-auth --until succeeded --save pasted &`, and run
  `drive.ts r rpc auth/start '{"provider": "openai"}' --hold`: the watch shows
  `waiting` with the `browser` interaction, whose `url` names the fake's
  `/api/accounts/authorize`. Answer it with
  `drive.ts r rpc auth/respond '{"provider": "openai", "flow": "<flow>", "response": {"_tag": "callback", "url": "http://127.0.0.1:<port>/auth/callback?code=c&state=<state>&client_id=oaiapp_test"}}'`:
  the watch shows `verifying`, then `succeeded` with
  `"message": "ada@example.com · ChatGPT Plus"`.
  `/tmp/sigma-verify/r/home/auth/openai.json` is `-rw-------` and names
  `"client_id": "oaiapp_test"`, and
  `drive.ts r sigma exec --provider openai hello` prints `Hello there`, its
  request `as recorded`.
- **Terminal, wire.** In a `terminal_sign_in` run, run `drive.ts r serve`
  and `drive.ts r rpc providers/list '{}'`: `claude` is `signed_out` with
  `not signed in to Claude Code`. Run
  `drive.ts r rpc auth/start '{"provider": "claude"}' --hold` and
  `drive.ts r watch-auth --until waiting`: a `terminal` interaction whose
  `command` is the fake's path with `auth` and `login`. Answer it with
  `drive.ts r rpc auth/respond '{"provider": "claude", "flow": "<flow>", "response": {"_tag": "terminal_exited", "success": false}}'`:
  the sign-in fails with `` `claude auth login` did not finish ``. Start a
  second sign-in, follow it with
  `drive.ts r watch-auth --until succeeded --save terminal-wire &`, and
  answer it `"success": true`: it goes `verifying`, then `succeeded` with
  `"message": "person@example.com · Claude Max"`.
- **Terminal, CLI.** In a fresh `terminal_sign_in` run, run
  `drive.ts r sigma login claude`: stdout `fake claude auth login done`,
  stderr `signed in to claude as person@example.com · Claude Max`, exit 0, and
  `evidence/fake-claude/log.ndjson` holds a line with `"auth":["login"]`.
- **Sign out.** In the **Paste, faked** run, start
  `drive.ts r watch-auth --until signed_out --save signed-out &`, then run
  `drive.ts r sigma logout openai`: exit 0, stderr
  `signed out of openai: signed out`, and the watch ends with
  `"phase": "signed_out"` for `openai`, and `auth/openai.json` holds only
  `{"client_id": "oaiapp_test", "email": "ada@example.com"}`. A later
  `watch-auth` starts with that state, so start the watch before the logout.
  `drive.ts r rpc auth/logout '{"provider": "openai"}'` answers the provider
  with `"status": "signed_out"`.
- **Older sign-in.** In a plain run, write
  `{"access_token": "x.e30.y", "refresh_token": "stale", "expires_at_ms": 99999999999999, "account_id": "acct"}`
  to `/tmp/sigma-verify/r/home/auth/openai.json`, as a sigma from before
  dynamic registration saved it, and run
  `drive.ts r sigma exec --provider openai hi`: exit 1, stderr
  `/tmp/sigma-verify/r/home/auth/openai.json is a sign-in from before sigma registered with ChatGPT; sign in again`,
  and `providers/list` shows `openai` `signed_out`.
- **agy signed out, faked.** In a run made with
  `drive.ts r up --fake-agy signed_out --fake-agy-probe models_signed_out`,
  run `drive.ts r serve` and `drive.ts r rpc providers/list '{}'`: `agy` is
  `signed_out` with `"message": "not signed in to agy"` and
  `"signIn": ["paste_code"]`. `drive.ts r sigma exec --provider agy hi`
  exits 1 with `agy is not signed in; sign in to agy again`; take the
  conversation from `drive.ts r rpc conversation/list`, and
  `drive.ts r timeline <conversation> --json` ends on an `end` row with
  `"outcome": "failed"`, `"reason": "signed_out"` and `"provider": "agy"`,
  printed as `✗ failed: agy is not signed in; sign in to agy again`.
- **agy paste, faked.** In a plain `drive.ts r up` run, run
  `drive.ts r serve` and `drive.ts r rpc auth/start '{"provider": "agy"}' --hold`:
  `drive.ts r watch-auth --until waiting` shows a `paste_code` interaction
  whose `url` is the recorded `https://accounts.google.com/o/oauth2/auth?...`
  link. Answer it with
  `drive.ts r rpc auth/respond '{"provider": "agy", "flow": "<flow>", "response": {"_tag": "code", "text": "4/0Ab-code"}}'`:
  the watch ends `succeeded`, and `evidence/fake-agy/log.ndjson` holds
  `{"login":0,"pasted":"4/0Ab-code"}`. (In the signed-out run above the same
  steps end `failed` with `not signed in to agy`: its probe stays signed out.)
- **Not installed.** In a run whose `config.toml` has `[providers.agy-none]`
  with `driver = "agy"` and `binary = "/tmp/sigma-no-agy-here"`,
  `providers/list` shows `agy-none` `not_installed` with
  `there is no agy at /tmp/sigma-no-agy-here`, and
  `drive.ts r rpc auth/start '{"provider": "agy-none"}'` fails
  `CannotSignIn` with that message.
- **Cannot.** `drive.ts r sigma login nope`: exit 1, stderr
  `no provider named nope; there are script, claude, openai, agy`, and any providers the home's `config.toml` adds.
  `drive.ts r sigma login script`: exit 1, `script has nothing to sign in to`.
  `drive.ts r sigma logout nope`: `no provider named nope`.
  `drive.ts r sigma logout script`: `there is nothing to sign out of`.
  `drive.ts r rpc auth/start '{"provider": "openai", "method": "terminal"}'`:
  a `CannotSignIn` error, `openai can't sign in by terminal`; `script` also
  fails `CannotSignIn`, and `nope` fails `UnknownProvider`.

- **Second account.** In a fresh run made with
  `drive.ts r up --fake-openai text_answer --openai-signed-out --openai-refreshes 1`,
  write `[providers.openai-work]` with `driver = "openai"` to the home's
  `config.toml`, run `drive.ts r serve`, start
  `drive.ts r watch-auth --until succeeded --save second-account &` and run
  `drive.ts r rpc auth/start '{"provider": "openai-work"}' --hold`, then answer its
  `browser` interaction as in **Paste, faked**: the watch shows `starting`,
  `waiting`, `verifying`, then `succeeded` with
  `ada@example.com · ChatGPT Plus`. `auth/` holds `openai-work.json` and
  `chatgpt-host-id`, no `openai.json`, and `providers/list` shows
  `openai-work` `ready` while `openai` stays `signed_out`.
  `drive.ts r rpc auth/logout '{"provider": "openai-work"}'` answers it
  `signed_out` and leaves only its registration in the file.
- **Restart.** Every sign-in state is committed to the `sigma.sign_ins`
  document before any connection sees it. In a run made as for **Second
  account**, start `drive.ts r rpc auth/start '{"provider": "openai"}' --hold`,
  wait for `drive.ts r watch-auth --until waiting`, then
  `drive.ts r kill-server` and `drive.ts r serve`:
  `drive.ts r watch-auth --until failed` shows that flow `failed` with
  `the server stopped before this sign-in finished`, and `auth/respond` to it
  answers `{"accepted": false}`.

## Contexts

- **SSH.** `sigma login openai` prints the address and opens no browser; the
  person signs in on their own machine, where the browser ends on a
  `http://127.0.0.1:<port>/auth/callback?...` address it cannot load, and
  pastes that address into `sigma login`. `sigma login agy` works the same
  way everywhere: agy's link opens anywhere and the code is pasted. Claude has
  only its terminal sign-in.
- **Second client.** Any client can start, follow, answer or cancel a sign-in; it lasts while a connection that started it is open.
- **Idle.** A running sign-in keeps the server up after its last watcher leaves, until it ends; it ends `cancelled` once every connection that started it has closed.
- **Server restart.** A sign-in still running when the server stops ends `failed` for the next server's connections.

## Tests

Stack, `packages/sigma/test/stack.test.ts`:

- signout, signin-cannot: sigma logout and login sign out of a provider and refuse one sigma does not have
- signin-terminal: sigma login claude runs Claude Code's own sign-in in its terminal, then names the account
- signin-cancel: a sign-in that sigma login runs, cancelled from another connection, stops Claude's sign-in in its terminal and says so

Provider, `packages/sigma/test/providers.test.ts`:

- provider-config, provider-name, signin-status, model-list, ephemeral-listed: two instances of one provider each list, under their names, and report their health and their models
- signin-paste, signout: one instance signs in and out on its own, and every connection sees it
- signin-cancel: a sign-in cancelled from another connection ends cancelled for every connection, and an answer to it after is not taken
- signin-shared: a sign-in the server stopped during is failed for every connection of the next server
- signin-browser, openai-sign-in: signing in through a browser saves the tokens for this user only and names the account
- signin-paste: the address a browser on another machine ends on, pasted back, finishes the sign-in; one from another sign-in or cut short is refused, saying why, and an answer of another kind is refused
- server-idle-exit, signin-browser: a sign-in keeps the server up past the idle grace while the connection that started it stays open, though no client watches, until it ends
- signin-abandoned, server-idle-exit: a sign-in ends cancelled for every client once the connections that started it have all closed, and lets the server exit
- openai-sign-in, signout: signing out ends the sign-in at ChatGPT and keeps sigma's registration, so the next sign-in asks as the client ChatGPT issued, for the same account
- openai-sign-in, signout: a sign-in ChatGPT answers for another client, as for another account, keeps that client, and signing out twice forgets it, so the next sign-in registers anew
- openai-sign-in, signin-signed-out-end: a sign-in saved as the Codex CLI, before sigma registered, reads as signed out, and a run on it says to sign in again
- signin-refused: an answer for another sign-in is turned away, and a sign-in the browser refused fails saying why
- signin-cannot: sigma refuses to sign in to a provider it does not have, one with nothing to sign in to, and a way the provider does not offer

Provider, `packages/sigma/test/agy.test.ts`:

- gemini-health, provider-signed-out, signin-signed-out-end: a signed-out agy is listed as signed out with its pasted-code sign-in, and a run on it ends saying its account is signed out
- signin-paste-code: agy signs in by its own sign-in, with no terminal: the link it prints is shown, the code a person pastes reaches it, and agy is then ready
- signin-not-installed: a sign-in to an agy that is not on the machine is refused, saying it is not there, and starts no flow

Provider, `packages/sigma/test/claude.test.ts` and `openai.test.ts`:

- claude-sign-in-error, signin-signed-out-end: a signed-out Claude Code fails the run with its own words, and its end says the account is signed out
- signout, claude-sign-in: a sign-out that leaves Claude Code signed in, as an Anthropic profile does, is refused saying where its account comes from, and Claude stays ready
- openai-expired, signin-signed-out-end: a sign-in whose refresh is turned down fails the run, its end says the account is signed out, and ChatGPT is listed signed out, saying why
- compaction-overflow, signin-signed-out-end: a compaction ChatGPT turns away because the sign-in expired ends the run saying the account is signed out
- openai-credential-command, signin-signed-out-end: a credential_command that fails or prints something else ends the run signed out with its first line on stderr, until it answers again
- openai-credential-command, signin-signed-out-end: a token ChatGPT turns down is asked for again, and while the command still prints it no run sends it and the provider is listed signed out
- openai-credential-command, signin-cannot: signing in to or out of a provider whose credential_command supplies its token is refused, saying so, and a provider without one still signs in

Wire, `packages/sigma/test/timeline.test.ts`:

- signin-signed-out-end: a run whose provider is signed out ends on a row naming the reason and the provider to sign in to

## Gotchas

- `sigma login` follows only the sign-in it started; another client's
  sign-in shows only on `auth/watch`.
- `sigma login openai` and `sigma login agy` open the address in this
  machine's browser (`xdg-open` or `open`) unless `SSH_CONNECTION` or
  `SSH_TTY` is set.
- `drive.ts r sigma` gives `sigma` no input, so a pasted address or code is
  driven with `auth/respond` (**Paste, wire**, **agy paste, faked**), which is what
  `sigma login` sends, and `^C` with `auth/cancel`.
- Each browser sign-in listens on a free port of its own, so sign-ins from
  several homes run side by side; take the port from the `redirect_uri`.
- ChatGPT's registration and the machine's host id stay in `auth/` after a
  sign-out; sign out again to forget the registration and register anew.
- agy's sign-in runs `agy acp --login` with `SSH_CONNECTION` set, the only way
  agy 1.5 asks for a pasted code instead of opening a browser.
- `providers/list`, `sigma login claude` and `sigma logout claude`
  run Claude Code: the fake, logging the logout as `{"auth":["logout"]}`,
  unless the run is `--real-claude`, where `sigma logout claude` runs your
  own `claude auth logout`.
- The fake ChatGPT grants a token only from `--openai-refreshes`, so a faked
  sign-in needs at least 1; with none it fails after `waiting` with
  `token exchange failed (400: invalid_grant)`.
- A sign-in lasts only while a connection that started it is open: start it
  with `rpc auth/start ... --hold` or `sigma login ... &`, and answer it from
  any connection. A plain `rpc auth/start` hangs up, and its sign-in ends
  `cancelled` at once.

## With a real account

Proves a sign-in finishes against the real services. Every step needs a
person at a browser; the agent drives the commands and the person signs in.
Follow the skill's [Real accounts](../SKILL.md#real-accounts), except that the
provider starts signed out. Give every wait for the person
`--timeout 300000`, and keep `evidence/`.

- **ChatGPT, browser here (needs a person).** In a run made with plain
  `drive.ts r up`, run `drive.ts r serve` and
  `drive.ts r rpc providers/list '{}'`: `openai` is `signed_out`. Start
  `drive.ts r sigma login openai &` and run
  `drive.ts r watch-auth --until waiting --timeout 20000`: its `browser`
  interaction names the `url`,
  `https://auth.openai.com/api/accounts/authorize?client_id=dynamic_agent_client&agent_name_hint=Sigma&...`.
  The person opens it in a browser on this machine and allows Sigma; the
  browser calls back by itself.
  `drive.ts r watch-auth --until succeeded --timeout 300000` ends with
  `"message": "<email> · ChatGPT <plan>"`, and the login prints
  `signed in to openai as <email> · ChatGPT <plan>`, exit 0.
  `ls -l /tmp/sigma-verify/r/home/auth/openai.json` is `-rw-------` and the
  file names an issued `"client_id": "oaiapp_..."`.
  `drive.ts r sigma exec --provider openai 'Reply with one word: ok'` prints
  `ok`. To keep this sign-in for other runs, copy that file now, as
  [Real accounts](../SKILL.md#real-accounts) says.
- **ChatGPT, pasted (needs a person).** In the same run,
  `drive.ts r sigma logout openai`, then start
  `drive.ts r sigma login openai &` and run
  `drive.ts r watch-auth --until waiting --timeout 20000`: the `url` now asks
  as the issued client, with `login_hint`. The person opens it on another
  machine and allows Sigma; the browser ends on an address starting
  `http://127.0.0.1:<port>/auth/callback?` that it cannot load. The person
  sends it to you, and you run
  `drive.ts r rpc auth/respond '{"provider": "openai", "flow": "<flow>", "response": {"_tag": "callback", "url": "<that address>"}}'`.
  Then `drive.ts r watch-auth --until succeeded --timeout 300000`, and a
  turn answers as above.
- **agy, pasted code (needs a person).** In a run made with
  `drive.ts r2 up --real-agy`, set `HOME` for agy to a fresh folder, so the
  sign-in does not touch your own agy's: write `[providers.agy-alt]` with
  `driver = "agy"` and `env = { HOME = "/tmp/sigma-verify/r2/agy-home" }` to
  the home's `config.toml`. Run `drive.ts r2 serve`: `agy-alt` is
  `signed_out`. Start `drive.ts r2 sigma login agy-alt &` and
  `drive.ts r2 watch-auth --until waiting --timeout 20000`: its
  `paste_code` interaction names a `https://accounts.google.com/o/oauth2/auth?...`
  link. The person opens it anywhere, signs in, and sends you the code the
  page shows; run
  `drive.ts r2 rpc auth/respond '{"provider": "agy-alt", "flow": "<flow>", "response": {"_tag": "code", "text": "<the code>"}}'`.
  `drive.ts r2 watch-auth --until succeeded --timeout 300000`, then
  `drive.ts r2 sigma exec --provider agy-alt 'Reply with one word: ok'`
  prints `ok`.

- **Claude, terminal (needs a person).** In a run made with
  `drive.ts r2 up --real-claude`, write
  `[providers.claude-alt]` with `driver = "claude"` and
  `config_dir = "/tmp/sigma-verify/r2/claude-alt"` to the home's
  `config.toml`, so the sign-in lands there and not in your own Claude Code.
  Run `drive.ts r2 serve` and
  `drive.ts r2 rpc providers/list '{}' --timeout 60000`: `claude` is `ready`,
  and `claude-alt` is `signed_out`. Where
  Claude Code is signed in by its environment, as in a cloud session that runs sigma,
  `claude-alt` is `ready` too; report that and skip this step. Claude Code's
  sign-in asks for a browser and a pasted code, so it needs a terminal:
  `drive.ts r2 sigma` gives `sigma` none. The person runs, in a terminal on
  this machine, from the checkout,
  `SIGMA_HOME=/tmp/sigma-verify/r2/home bun packages/sigma/src/main.ts login claude-alt`,
  which reaches the server `drive.ts r2 serve` started; the person signs in
  and pastes the code: `signed in to claude-alt`, with `as <account>` when
  Claude Code names one, exit 0. To prove the cancel instead, the person
  presses `^C` twice (Claude Code's sign-in needs both):
  ``signing in to claude-alt failed: \`claude auth login\` did not finish``,
  exit 1.

Save each `sigma` output, the person's login output, and a `providers/list`
after it in `evidence/`.
