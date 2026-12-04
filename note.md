# Sigma sign-in: agy by pasted code, ChatGPT by OpenAI's documented flow (protocol 6)

**What changed for you**

- **agy** signs in from any client with a link and a pasted code. Sigma runs `agy acp --login` with `SSH_CONNECTION` set, which is the only way agy 1.5 asks for a pasted code. Sigma shows the link as a `paste_code` interaction and passes the code you send with `auth/respond {_tag: "code"}`. `sigma logout agy` asks agy to log out. An agy that is not on the machine is listed `not_installed`, and its sign-in is refused.
- **ChatGPT** signs in by OpenAI's documented flow for third-party agents. The first sign-in registers Sigma (`dynamic_agent_client`, `agent_name_hint=Sigma`). Later sign-ins ask as the issued `oaiapp_…` client. The browser answers on `127.0.0.1`; a browser on another machine pastes back the address it ends on. Turns go to `api.openai.com/v1/responses`. The device-code sign-in and the borrowed Codex CLI client id are gone. A sign-in saved by the old flow reads as signed out, so sign in again. Sign-out revokes the refresh token at ChatGPT and keeps the registration.
- A run that failed because its provider is signed out ends with `reason: "signed_out"` and the `provider` on its run end and end row, so a client can offer the sign-in.
- A sign-in belongs to the connections that called `auth/start` for it. It ends `cancelled` once they have all closed, so a crashed or restarted client never leaves one holding the server.
- `providers/list` names each provider with `name`: Claude, ChatGPT, agy, or the `name` its `config.toml` table sets.
- `auth/respond` refuses an answer the sign-in can't use and says why in a new optional `message`, such as an address pasted from an earlier try. `sigma login` prints it, and the sign-in keeps waiting.
- A ChatGPT refresh counts as signed out only when ChatGPT turns it down (400 or 401). A network error or a 5xx is retried like any provider hiccup. A second `sigma logout openai` forgets the registration, so the next sign-in registers anew.

**Checked with real accounts** (agy 1.5.21 and ChatGPT, on `oma`): agy signed in with a pasted code, answered a turn, and logged out in 1.2 s. ChatGPT registered Sigma, answered, signed out keeping the `oaiapp_` client, signed in again as that client, and answered again. `/v1/models` returns the catalog shape Sigma reads.

**Trade-offs**

- No timeout of our own ends an abandoned sign-in. Neither provider has one: measured, agy waited 61 minutes and OpenAI's link has no expiry. Ownership by connection ends it instead.
- `drive.ts rpc` hangs up once answered, so a sign-in it starts is cancelled at once. `rpc auth/start … --hold` keeps the connection open in a `held` window, and `held-stop` closes it.
