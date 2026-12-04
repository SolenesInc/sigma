// ChatGPT through a ChatGPT sign-in: the account (sign-in, token refresh, health, the model catalog) and the provider
// behind the `Models` seam, which sends each request to the Responses API at `/v1/responses` with the person's own
// token, as OpenAI documents for open-source apps (SIWC models and inference), and streams its answer back.
import { Effect, Option, Queue, Semaphore, Stream } from "effect"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  defaultModelOf,
  ProviderError,
  type Health,
  type OnceAnswer,
  type OnceRequest,
  type ProviderAccount,
  type ProviderInstance,
} from "../kind.ts"
import type { Provider } from "../models.ts"
import type { AssistantMessage, AssistantMessageEvent } from "../types.ts"
import { catalog, CHATGPT_API, type Catalog } from "./catalog.ts"
import {
  accountOf,
  fromTokens,
  isExpired,
  loadCredentials,
  loadRegistration,
  refreshed,
  revoked,
  saveCredentials,
  saveRegistration,
  type AccessToken,
  type Credentials,
} from "./credentials.ts"
import { commandSignIn } from "./command.ts"
import { grammarInputs, requestBody } from "./request.ts"
import { httpFailure, ResponseReader, SIGN_IN_REFUSED, STREAM_CUT, ZERO_USAGE } from "./response.ts"
import { signIn } from "./signin.ts"
import { events } from "./sse.ts"
import { getCurrentTools } from "../transcript.ts"

export { CHATGPT_API, events, httpFailure, SIGN_IN_REFUSED }
export { NO_RESULT } from "./request.ts"
export { responseFailure } from "./response.ts"
export type { AccessToken, Catalog, Credentials }

export const BASE_URL = "https://api.openai.com/v1"
export const AUTH_BASE = "https://auth.openai.com"

/**
 * This machine's id for ChatGPT, `urn:uuid:<v4>` as the SIWC overview allows: made at the first sign-in and kept
 * beside the sign-ins, so every sign-in from this home sends the same one. It names no person.
 */
const hostIdOf = (authDir: string) =>
  Effect.try({
    try: () => {
      const path = join(authDir, "chatgpt-host-id")
      const kept = existsSync(path) ? readFileSync(path, "utf8").trim() : ""
      if (kept.startsWith("urn:uuid:")) return kept
      mkdirSync(authDir, { recursive: true, mode: 0o700 })
      const id = `urn:uuid:${crypto.randomUUID()}`
      writeFileSync(`${path}.partial`, id, { mode: 0o600 })
      renameSync(`${path}.partial`, path)
      return id
    },
    catch: (error) => failure(`could not keep this machine's id for ChatGPT in ${authDir}: ${String(error)}`),
  })

export interface ChatGptOptions {
  /** Where this instance keeps its sign-in. */
  readonly authPath: string
  /** Where it keeps the model list ChatGPT last sent. */
  readonly modelsPath: string
  readonly authBase: string
  readonly baseUrl: string
  /** sigma's own instructions, sent before the conversation's. */
  readonly instructions: string
  /** Lists only the saved model list, never asking ChatGPT, so neither the sign-in nor the list is rewritten. */
  readonly readOnly?: boolean
  /**
   * The command that prints this instance's access token, its `credential_command`: sigma then keeps no sign-in at
   * `authPath`, and signs in and out of nothing.
   */
  readonly credentialCommand?: ReadonlyArray<string>
}

const failure = (message: string) => new ProviderError({ message })

/** One instance's sign-in: the token a request uses, a new one when it expires or ChatGPT turns it down. */
export interface ChatGptAuth {
  readonly signedIn: Effect.Effect<AccessToken, ProviderError>
  /** A fresh token after ChatGPT turned `turnedDown` away: another request's, or a new one. */
  readonly afterRejection: (turnedDown: AccessToken) => Effect.Effect<AccessToken, ProviderError>
  /** Records how a request signed with `token` went: `refused` undefined when accepted, else why it was refused. */
  readonly settle: (token: AccessToken, refused: string | undefined) => void
  readonly headers: (token: AccessToken) => Record<string, string>
}

export interface ChatGpt {
  readonly account: ProviderAccount
  readonly auth: ChatGptAuth
  readonly catalog: Catalog
}

/** Where an instance's token comes from, and how it is signed in and out. */
type SignInSource = Pick<ProviderAccount, "signInMethods" | "signInRefused" | "signIn" | "signOut"> & {
  readonly auth: ChatGptAuth
  readonly health: Effect.Effect<Health>
}

/** The sign-in sigma keeps at `authPath`, refreshed when it expires; `signedIn` is told of each new sign-in. */
const keptSignIn = Effect.fnUntraced(function* (options: Omit<ChatGptOptions, "instructions">, signedIn: () => void) {
  const signingIn = yield* Semaphore.make(1)
  let rejected: string | undefined

  const refresh = (credentials: Credentials) =>
    refreshed(credentials, options.authBase).pipe(
      Effect.tap((fresh) => saveCredentials(options.authPath, fresh)),
      // Only a refresh ChatGPT turned down signs the account out; one that could not reach it is tried again.
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (error.reason === "signed_out") rejected = error.message
        }),
      ),
    )

  const auth: ChatGptAuth = {
    signedIn: signingIn.withPermits(1)(
      Effect.flatMap(loadCredentials(options.authPath), (credentials) =>
        isExpired(credentials) ? refresh(credentials) : Effect.succeed(credentials),
      ),
    ),
    afterRejection: (turnedDown) =>
      signingIn.withPermits(1)(
        Effect.flatMap(loadCredentials(options.authPath), (saved) =>
          saved.access_token !== turnedDown.access_token && !isExpired(saved) ? Effect.succeed(saved) : refresh(saved),
        ),
      ),
    settle: (_token, refused) => {
      rejected = refused
    },
    headers: (token) => ({ authorization: `Bearer ${token.access_token}` }),
  }

  const health: Effect.Effect<Health> = Effect.match(signingIn.withPermits(1)(loadCredentials(options.authPath)), {
    onFailure: (): Health => ({ status: "signed_out", message: "not signed in to ChatGPT" }),
    onSuccess: (credentials): Health => {
      const account = accountOf(credentials)
      if (rejected) return { status: "signed_out", message: rejected, ...(account ? { account } : {}) }
      return { status: "ready", ...(account ? { account } : {}) }
    },
  })

  return {
    auth,
    health,
    signInMethods: ["browser"],
    signIn: (method, flow) =>
      Effect.gen(function* () {
        if (method !== "browser") return yield* failure(`ChatGPT can't sign in by ${method}`)
        const server = { authBase: options.authBase, hostId: yield* hostIdOf(dirname(options.authPath)) }
        const { registration, tokens } = yield* signIn(server, flow, loadRegistration(options.authPath))
        yield* signingIn.withPermits(1)(saveCredentials(options.authPath, yield* fromTokens(registration, tokens)))
        rejected = undefined
        signedIn()
      }),
    signOut: signingIn.withPermits(1)(
      Effect.gen(function* () {
        const saved = yield* Effect.option(loadCredentials(options.authPath))
        if (Option.isSome(saved)) {
          const registration = yield* revoked(saved.value, options.authBase)
          return yield* saveRegistration(options.authPath, registration)
        }
        // Signed out already: a second sign-out forgets the registration too, so the next sign-in registers anew, as one
        // must once the person disconnected sigma in ChatGPT's settings.
        yield* Effect.try({
          try: () => rmSync(options.authPath, { force: true }),
          catch: (error) => failure(`could not sign out: ${String(error)}`),
        })
      }),
    ),
  } satisfies SignInSource
})

/** The account half of an instance: what a ChatGPT instance answers whatever runs its conversations. */
export const openChatGpt = Effect.fnUntraced(function* (options: Omit<ChatGptOptions, "instructions">) {
  // One ask for the models at a time, so a default chosen while the first ask is out waits for the account's list.
  const asking = yield* Semaphore.make(1)
  const models = catalog(options.modelsPath)
  let askedForModels = false
  const source: SignInSource =
    options.credentialCommand === undefined
      ? yield* keptSignIn(options, () => {
          askedForModels = false
        })
      : yield* commandSignIn(options.credentialCommand)
  const { auth } = source

  const fetchModels = Effect.gen(function* () {
    const token = yield* auth.signedIn
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(`${options.baseUrl}/models`, { signal, headers: auth.headers(token) }),
      catch: (error) => failure(`could not reach ChatGPT: ${String(error)}`),
    })
    if (!response.ok) return yield* failure(`ChatGPT answered ${response.status} when asked for its models`)
    const body = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => failure("ChatGPT sent a model list that is not JSON"),
    })
    yield* Effect.try({
      try: () => models.fetched(body),
      catch: (error) => failure(`ChatGPT sent a model list sigma can't read: ${String(error)}`),
    })
  })

  const account: ProviderAccount = {
    kind: "openai",
    name: "ChatGPT",
    health: () => source.health,
    models: (refresh) =>
      Effect.gen(function* () {
        if (!options.readOnly)
          yield* asking.withPermits(1)(
            Effect.suspend(() => {
              if (!refresh && askedForModels) return Effect.void
              askedForModels = true
              return Effect.ignore(fetchModels)
            }),
          )
        return models.listed()
      }),
    signInMethods: source.signInMethods,
    ...(source.signInRefused === undefined ? {} : { signInRefused: source.signInRefused }),
    signIn: source.signIn,
    signOut: source.signOut,
  }
  return { account, auth, catalog: models } satisfies ChatGpt
})

// One POST to `/responses`, signed in, refreshing the sign-in once when ChatGPT turns it down. Answers the
// response to read, or why the request failed.
const post = (chatgpt: ChatGpt, baseUrl: string, body: unknown, signal: AbortSignal) =>
  Effect.gen(function* () {
    const { auth } = chatgpt
    let token = yield* auth.signedIn
    for (let retried = false; ; retried = true) {
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(`${baseUrl}/responses`, {
            method: "POST",
            signal,
            headers: {
              ...auth.headers(token),
              accept: "text/event-stream",
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          }),
        catch: (error) => failure(`could not reach ChatGPT: ${String(error)}`),
      })
      if (response.ok) {
        auth.settle(token, undefined)
        return response
      }
      const text = yield* Effect.promise(() => response.text().catch(() => ""))
      if (response.status === 401 && !retried) {
        token = yield* auth.afterRejection(token)
        continue
      }
      let error: unknown = text
      try {
        error = JSON.parse(text)
      } catch {}
      if (response.status !== 401) return yield* failure(httpFailure(response.status, error))
      auth.settle(token, SIGN_IN_REFUSED)
      return yield* new ProviderError({ message: httpFailure(response.status, error), reason: "signed_out" })
    }
  })

/**
 * The seam's events for one request to `/responses`: `body`, or why it could not be made, which ends the stream
 * as its `error` event without a request.
 */
const responseEvents = (
  chatgpt: ChatGpt,
  options: ChatGptOptions,
  /** Made as the stream runs, so its timestamp is the request's. */
  makeTemplate: () => AssistantMessage,
  made: () => { readonly body: unknown; readonly inputs: ReadonlyMap<string, string> },
  onPayload?: (body: unknown) => Promise<unknown>,
) =>
  Stream.callback<AssistantMessageEvent>((queue) =>
    Effect.gen(function* () {
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      )
      const template = makeTemplate()
      let inputs: ReadonlyMap<string, string> = new Map()
      let body: unknown
      try {
        ;({ body, inputs } = made())
      } catch (error) {
        // A malformed grammar tool: the request is never sent, and the run ends saying which tool.
        const reader = new ResponseReader(template, inputs)
        yield* Queue.offer(queue, reader.fail(error instanceof Error ? error.message : String(error)))
        return yield* Queue.end(queue)
      }
      if (onPayload !== undefined) {
        const replaced = yield* Effect.promise(() => onPayload(body))
        if (replaced !== undefined) body = replaced
      }
      const reader = new ResponseReader(template, inputs)
      const answered = yield* Effect.result(post(chatgpt, options.baseUrl, body, controller.signal))
      if (answered._tag === "Failure") {
        yield* Queue.offer(queue, reader.fail(answered.failure.message, answered.failure.reason))
        return yield* Queue.end(queue)
      }
      yield* Queue.offer(queue, reader.start())
      const stream = events(answered.success.body!, controller.signal)
      while (!reader.ended) {
        const next = yield* Effect.tryPromise({
          try: () => stream.next(),
          catch: (error) => String(error),
        }).pipe(Effect.result)
        if (next._tag === "Failure") {
          yield* Queue.offer(queue, reader.fail(`the response stream broke: ${next.failure}`))
          break
        }
        if (next.success.done) {
          yield* Queue.offer(queue, reader.fail(STREAM_CUT))
          break
        }
        for (const event of reader.push(next.success.value)) yield* Queue.offer(queue, event)
      }
      yield* Queue.end(queue)
    }),
  )

const templateOf = (api: string, provider: string, model: string): AssistantMessage => ({
  role: "assistant",
  content: [],
  api,
  provider,
  model,
  usage: ZERO_USAGE,
  stopReason: "pending",
  timestamp: Date.now(),
})

/** The provider behind the seam for one instance, named `id`. */
export const chatGptProvider = (id: string, chatgpt: ChatGpt, options: ChatGptOptions): Provider => ({
  id,
  get models() {
    return chatgpt.catalog.chatModels(id, options.baseUrl)
  },
  // The account's list as ChatGPT sends it now, asked for on each call: a model looked up and missing from the list
  // sigma has, such as one ChatGPT added since, is served without a models/list first, even after an earlier ask failed.
  available: Effect.suspend(() =>
    Effect.map(chatgpt.account.models(true), () => chatgpt.catalog.chatModels(id, options.baseUrl)),
  ),
  streamSimple: (model, context, request) =>
    responseEvents(
      chatgpt,
      options,
      () => templateOf(model.api, model.provider, model.id),
      () => ({
        inputs: grammarInputs(getCurrentTools(context.messages)),
        body: requestBody(
          {
            model: model.id,
            instructions: options.instructions,
            ...(request.reasoning === undefined ? {} : { reasoning: request.reasoning }),
            ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
          },
          context,
        ),
      }),
      request.onPayload === undefined ? undefined : async (body) => request.onPayload!(body, model),
    ),
})

/**
 * The body of an ephemeral run's one request: the caller's system prompt alone as `instructions`, the prompt, no tools,
 * and a schema as ChatGPT's strict structured output, as `codex exec --output-schema` asks for it.
 */
const onceBody = (model: string, request: OnceRequest) => ({
  model,
  ...(request.effort === undefined ? {} : { reasoning: { effort: request.effort } }),
  instructions: request.system ?? "",
  input: [{ type: "message", role: "user", content: [{ type: "input_text", text: request.prompt }] }],
  tools: [],
  tool_choice: "auto",
  parallel_tool_calls: false,
  store: false,
  stream: true,
  ...(request.schema === undefined
    ? {}
    : { text: { format: { type: "json_schema", name: "answer", schema: request.schema, strict: true } } }),
})

/** An ephemeral run: one request, so one turn; with a schema, the answer's text is its value as JSON. */
const once = (id: string, chatgpt: ChatGpt, options: ChatGptOptions) => (request: OnceRequest) =>
  Effect.gen(function* () {
    const model = request.model ?? (yield* defaultModelOf(chatgpt.account))
    if (model === undefined) return yield* failure("ChatGPT lists no models")
    const body = onceBody(model, request)
    const ended = yield* responseEvents(
      chatgpt,
      options,
      () => templateOf(CHATGPT_API, id, model),
      () => ({ body, inputs: new Map() }),
    ).pipe(Stream.runLast)
    const message = Option.getOrUndefined(ended)
    const final = message?.type === "done" ? message.message : message?.type === "error" ? message.error : undefined
    if (final === undefined || final.stopReason === "error" || final.stopReason === "aborted")
      return yield* failure(final?.errorMessage ?? STREAM_CUT)
    const text = final.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("")
    return { text, model, turns: 1, usage: final.usage } satisfies OnceAnswer
  })

/** A ChatGPT instance: its account, and the provider its conversations run on. */
export const chatGptInstance = (id: string, options: ChatGptOptions): Effect.Effect<ProviderInstance> =>
  Effect.map(openChatGpt(options), (chatgpt) => ({
    ...chatgpt.account,
    id,
    provider: chatGptProvider(id, chatgpt, options),
    once: once(id, chatgpt, options),
  }))
