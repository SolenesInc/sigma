# @sigma/models

What the harness asks of a model: the message types entries store, the `Models`
seam, and the providers behind it.

## The seam

`Models` (`src/models.ts`) has pi-ai's call surface on Effect: `getModel`,
`getModelsOfType`, `getModelOfType`, `getAvailableOfType`, `streamSimple`,
`completeSimple`, `fetchDeferred`, `cancelDeferred`, `classify` and
`generateImages`. `fromProviders(providers, { identity })` builds one from
`Provider`s; a request goes to its model's provider.

- A method the provider does not implement fails with
  `Unsupported { method, provider }`. A model whose provider is not in this
  `Models` fails with `UnknownProvider { provider }`. These are the seam's only
  failures.
- A provider's own failure, such as an HTTP error, is the stream's final `error`
  event: an `AssistantMessage` with `stopReason: "error"`. The harness stores
  that message, and `isRetryableAssistantError` and `isContextOverflow` read it.
- Cancelling is interrupting. An interrupted stream emits nothing more, and the
  consumer keeps the partial it saw, so requests carry no `AbortSignal`.
- `streamSimple` normalizes the context into a transcript, merges the request's
  `identity` over the default one, and sets `durationMs` on the final message.

## Provider kinds

A provider kind (`src/kind.ts`) is one way to reach models: ChatGPT, Claude Code
or the script. A home's config names instances of a kind, such as `openai` and
`openai-work`, and `ProviderKind.open(id, settings)` opens each one as a
`ProviderInstance`:

- its account: `health`, `models`, `picksItsOwnModel`, `signInMethods`, `signIn`
  and `signOut`, the same for every kind, which the server serves as
  `providers/list`, `models/list` and `auth/*`, and `own`, sigma's own copy of
  the kind's program where sigma can put one on the machine, served as
  `install/*`;
- `provider`, the `Provider` this seam routes the instance's requests to,
  named by the instance's id. Claude Code runs its own loop and has none.

An instance that can answer an ephemeral run has `once`: one prompt, with the
caller's system prompt in place of its own, no tools, an optional JSON Schema
and turn limit, answered with its text, the schema's value, turns and usage.
ChatGPT sends one request, the script plays its root's next step,
and Claude Code's is `claudeOnce` in `packages/claude`.

`scriptInstance(steps)` is the `script` provider as an instance,
`chatGptInstance` ChatGPT's. Claude Code's account is `claudeAccount` in
`packages/claude`.

## Providers

- `scriptProvider(steps)` (`src/script.ts`) plays `SIGMA_MODEL_SCRIPT`'s steps
  (`ScriptStep`): `text` word by word with `delayMs` before each word, a `tool`
  call, a `fail` error, and `agent` to give a subagent its own steps, matched to
  the request's `metadata.agent` (default `/root`). When the steps run out, it
  answers `You said: <the last user text>`, 30 ms per word. It has no deferred, classifier or image support.
- `fauxProvider(options)` (`@sigma/models/faux`) is pi-ai's faux provider on
  Effect, for tests: scripted responses one per request, a deferred response
  pending for `deferred.pendingFetches` fetches, cancellation, pacing by
  `tokensPerSecond`, and usage estimated from the prompt with a simulated prompt
  cache per `sessionId`.

## ChatGPT

`@sigma/models/chatgpt` reaches ChatGPT through a person's ChatGPT sign-in.
`chatGptInstance(id, options)` opens one instance: its account (sign-in by
OpenAI's documented flow for open-source apps, token refresh, health, the model
catalog ChatGPT lists or the one bundled in `models.json`) and the provider
behind the seam, which sends each request to the Responses API at
`/v1/responses` with the person's own token and streams the answer back.

- A first sign-in registers sigma by dynamic registration
  (`client_id=dynamic_agent_client`, `agent_name_hint=Sigma`), with this
  home's host id, `auth/chatgpt-host-id`. The callback names the client
  ChatGPT issued; the sign-in file keeps it, and every exchange, refresh, later
  sign-in and revoke uses it. The browser calls back to `127.0.0.1` on a free
  port, or the person pastes the address it ended on.
- A sign-out revokes the refresh token and keeps the registration; a second
  sign-out forgets it. A sign-in ChatGPT answers for another client keeps that
  client. A sign-in file without a `client_id`, from before sigma registered,
  reads as signed out.
- A refresh ChatGPT turns down (400 or 401) signs the account out; one that
  could not reach ChatGPT, or that it answered with another error, fails the
  request, which is tried again.

- Every system message is folded into `instructions`, after the instance's
  own; the tools are the transcript's current ones. Nothing is stored on
  ChatGPT's side (`store: false`), so each request carries the whole input.
  Failed or stopped responses are left out of it, and a call left without a
  result is sent with `No result provided`.
- A tool whose `constrainedSampling` is a grammar is offered as a custom tool.
  The raw text the model writes for a call fills the tool's one string
  parameter, and goes back raw.
- A request ChatGPT turns down with 401 refreshes the sign-in once and goes
  again. Failures are the stream's `error` event: the HTTP status and body, a
  usage limit with its plan and reset time, the response's error code and
  message (`context_length_exceeded` is read as an overflow), or a stream cut
  before the response ended.
- The provider's `sessionId` is the `prompt_cache_key`; the token alone says
  who asks.

## Copied code

From pi-ai (`packages/ai/src`) in earendil-works/pi at commit `7d073328e`, under
the MIT license in `LICENSE`:

| File                 | From                                            | Left out                                          |
| -------------------- | ----------------------------------------------- | ------------------------------------------------- |
| `types.ts`           | `types.ts`                                      | provider option and compat types, telemetry spans |
| `model-schema.ts`    | `providers/model-schema.ts`, as plain types     | the catalog schemas                               |
| `estimate.ts`        | `utils/estimate.ts`                             |                                                   |
| `overflow.ts`        | `utils/overflow.ts`                             |                                                   |
| `retry.ts`           | `utils/retry.ts`                                | `retryAssistantCall`; the harness retries         |
| `streaming-json.ts`  | `utils/streaming-json.ts`                       |                                                   |
| `json-parse.ts`      | `utils/json-parse.ts`                           | `parseStreamingJson` and `partial-json`           |
| `transcript.ts`      | `utils/transcript.ts`                           |                                                   |
| `text.ts`            | `utils/text.ts`                                 |                                                   |
| `uuid.ts`            | `utils/uuid.ts`                                 |                                                   |
| `identity.ts`        | `utils/identity.ts`                             | header formatting for other providers             |
| `diagnostics.ts`     | `utils/diagnostics.ts`                          |                                                   |
| `faux.ts`            | `providers/faux.ts`, ported to Effect           |                                                   |
| `chatgpt/grammar.ts` | `api/constrained-sampling.ts`, the grammar half | JSON-schema strict mode                           |

`validation.ts` keeps pi-ai's `validateToolArguments` over `@sigma/schema`'s
`checkToolArguments`. `test/overflow.test.ts` and `test/retry.test.ts` are
pi-ai's tests for those files, on `bun:test`; `retry.test.ts` leaves out the
tests of `retryAssistantCall`.
