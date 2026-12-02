// ChatGPT's sign-in for open-source apps (D4): Sign in with ChatGPT by dynamic registration, as OpenAI documents it at
// developers.openai.com/siwc/token-sharing-open-source. The first sign-in asks as `dynamic_agent_client` under
// sigma's name, and the callback names the client ChatGPT issued for this account; later sign-ins ask as that client.
// A browser on the server's machine calls back to 127.0.0.1; one elsewhere ends on that address, which a person pastes.
import { ProviderError, type SignInFlow } from "../kind.ts"
import { Deferred, Effect } from "effect"
import { DYNAMIC_CLIENT, RESOURCE, requestTokens, type Tokens } from "./credentials.ts"

const CALLBACK_PATH = "/auth/callback"
/** `chatgpt.tokens.use.direct` is what lets sigma spend the person's plan (SIWC token reference). */
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
/** The name ChatGPT shows the person when sigma first registers, and lists among their connected apps. */
const AGENT_NAME = "Sigma"
const ANSWER_GRACE = "1 second"

export interface SignInServer {
  readonly authBase: string
  /** This machine, as ChatGPT tells installations apart: the same on every sign-in from it. */
  readonly hostId: string
}

/** The client ChatGPT issued for this account at its first sign-in, and who signed in. */
export interface Registration {
  readonly clientId: string
  readonly email?: string
}

export interface SignedIn {
  readonly registration: Registration
  readonly tokens: Tokens
}

const failure = (message: string) => new ProviderError({ message })

const randomText = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url")

const page = (status: number, message: string) =>
  new Response(
    `<!doctype html><meta charset=utf-8><title>Sigma</title><p style="font-family:sans-serif">${message}</p>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  )

type Callback =
  /** `message` is the browser's page; `pasted` tells a person who pasted it what to do. */
  | { readonly _tag: "ignored"; readonly status: number; readonly message: string; readonly pasted: string }
  | { readonly _tag: "refused"; readonly reason: string }
  | { readonly _tag: "code"; readonly code: string; readonly clientId?: string }

const NOT_AN_ANSWER = "That is not the address the sign-in ends on; paste the whole http://127.0.0.1 address"

const callback = (url: URL | undefined, state: string): Callback => {
  if (!url) return { _tag: "ignored", status: 400, message: "Not a sign-in answer.", pasted: NOT_AN_ANSWER }
  if (url.pathname !== CALLBACK_PATH)
    return { _tag: "ignored", status: 404, message: "Not found.", pasted: NOT_AN_ANSWER }
  const param = (name: string) => url.searchParams.get(name) ?? undefined
  // An address cut short carries no state: it is not the answer, but not another sign-in's either.
  if (param("state") === undefined)
    return { _tag: "ignored", status: 400, message: "Not a sign-in answer.", pasted: NOT_AN_ANSWER }
  if (param("state") !== state) {
    return {
      _tag: "ignored",
      status: 400,
      message: "This answer is for another sign-in.",
      pasted: "That address is from another sign-in; open the link again and paste the address it ends on",
    }
  }
  const error = param("error")
  if (error !== undefined) return { _tag: "refused", reason: param("error_description") ?? error }
  const code = param("code")
  const clientId = param("client_id")
  return code === undefined
    ? { _tag: "ignored", status: 400, message: "The answer carried no code.", pasted: NOT_AN_ANSWER }
    : { _tag: "code", code, ...(clientId === undefined ? {} : { clientId }) }
}

const parsed = (text: string) => {
  try {
    return new URL(text.trim())
  } catch {
    return undefined
  }
}

/** Who the ID token names, read from its claims: the token comes straight from ChatGPT's token endpoint. */
const emailOf = (idToken: string | undefined) => {
  try {
    const email = JSON.parse(Buffer.from((idToken ?? "").split(".")[1] ?? "", "base64url").toString("utf8"))?.email
    return typeof email === "string" && email !== "" ? email : undefined
  } catch {
    return undefined
  }
}

/** Signs in through a browser, as `registered` when this account has signed in before. */
export const signIn = (server: SignInServer, flow: SignInFlow, registered: Registration | undefined) =>
  Effect.gen(function* () {
    const verifier = randomText(32)
    const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url")
    const state = randomText(16)
    const answered = yield* Deferred.make<{ code: string; clientId?: string }, ProviderError>()
    const settled: Array<PromiseWithResolvers<boolean>> = []
    const listener = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          Bun.serve({
            hostname: "127.0.0.1",
            // Any free port: the documented flow lets only the port change between sign-ins.
            port: 0,
            fetch: async (request) => {
              const seen = callback(parsed(request.url), state)
              if (seen._tag === "ignored") return page(seen.status, seen.message)
              if (seen._tag === "refused") {
                Deferred.doneUnsafe(answered, Effect.fail(failure(`ChatGPT refused the sign-in: ${seen.reason}`)))
                return page(400, seen.reason)
              }
              const signedIn = Promise.withResolvers<boolean>()
              Deferred.doneUnsafe(answered, Effect.succeed(seen))
              settled.push(signedIn)
              return (await signedIn.promise)
                ? page(200, "Signed in to ChatGPT. You can close this tab.")
                : page(502, "Signing in failed.")
            },
          }),
        catch: (error) => failure(`could not listen on 127.0.0.1 for the browser's answer: ${String(error)}`),
      }),
      (listener) =>
        Effect.promise(() => listener.stop()).pipe(
          Effect.timeoutOrElse({ duration: ANSWER_GRACE, orElse: () => Effect.promise(() => listener.stop(true)) }),
        ),
    )
    const redirectUri = `http://127.0.0.1:${listener.port}${CALLBACK_PATH}`
    const url = new URL(`${server.authBase}/api/accounts/authorize`)
    for (const [key, value] of Object.entries({
      client_id: registered?.clientId ?? DYNAMIC_CLIENT,
      ...(registered === undefined
        ? { agent_name_hint: AGENT_NAME }
        : registered.email === undefined
          ? {}
          : { login_hint: registered.email }),
      ext_agent_host_id: server.hostId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: SCOPE,
      resource: RESOURCE,
      state,
      nonce: randomText(16),
      code_challenge: challenge,
      code_challenge_method: "S256",
    })) {
      url.searchParams.set(key, value)
    }
    // A pasted address this sign-in would ignore is refused when it is sent, saying why.
    yield* flow.show({ _tag: "browser", url: url.toString() }, (response) => {
      if (response._tag !== "callback") return undefined
      const seen = callback(parsed(response.url), state)
      return seen._tag === "ignored" ? seen.pasted : undefined
    })

    const pasted = Effect.gen(function* () {
      while (true) {
        const response = yield* flow.response
        if (response._tag !== "callback") continue
        const seen = callback(parsed(response.url), state)
        if (seen._tag === "refused") return yield* failure(`ChatGPT refused the sign-in: ${seen.reason}`)
        if (seen._tag === "code") return seen
      }
    })
    const answer = yield* Effect.raceFirst(Deferred.await(answered), pasted)
    return yield* Effect.gen(function* () {
      // The client ChatGPT names is the one it issued for the account signed in, another account's too; a
      // reauthorization may leave it out, and keeps the registered one.
      const clientId = answer.clientId ?? registered?.clientId
      if (clientId === undefined) return yield* failure("ChatGPT did not register sigma; sign in again")
      const tokens = yield* requestTokens(
        server.authBase,
        {
          grant_type: "authorization_code",
          client_id: clientId,
          code: answer.code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          resource: RESOURCE,
        },
        "exchange",
      )
      const email = emailOf(tokens.id_token) ?? (clientId === registered?.clientId ? registered.email : undefined)
      return { registration: { clientId, ...(email === undefined ? {} : { email }) }, tokens } satisfies SignedIn
    }).pipe(
      Effect.onExit((exit) => Effect.sync(() => settled.forEach((page) => page.resolve(exit._tag === "Success")))),
    )
  }).pipe(Effect.scoped)
