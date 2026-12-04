// A ChatGPT sign-in as sigma keeps it, one file per provider: the client ChatGPT issued sigma for this account, and
// its tokens while signed in. Signing out keeps the client, so the next sign-in reuses the registration (SIWC
// profiles and sessions). A file from before sigma registered, signed in as the Codex CLI, reads as signed out.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { Effect, Schema } from "effect"
import { ProviderError } from "../kind.ts"
import type { Registration } from "./signin.ts"

/** The client a first sign-in asks as, to be registered; never one to save. */
export const DYNAMIC_CLIENT = "dynamic_agent_client"
/** What the tokens are for: every sign-in, exchange and refresh names it. */
export const RESOURCE = "https://api.openai.com/v1"
const ACCOUNT_CLAIM = "https://api.openai.com/auth"
const PROFILE_CLAIM = "https://api.openai.com/profile"

const Registered = Schema.Struct({ client_id: Schema.String, email: Schema.optionalKey(Schema.String) })

const Credentials = Schema.Struct({
  client_id: Schema.String,
  email: Schema.optionalKey(Schema.String),
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_at_ms: Schema.Number,
})
export type Credentials = typeof Credentials.Type

/** What a request is signed with: a sign-in's access token, or one a credential command printed, and when it expires. */
export const AccessToken = Schema.Struct({ access_token: Schema.String, expires_at_ms: Schema.Number })
export type AccessToken = typeof AccessToken.Type

const TokensSchema = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optionalKey(Schema.String),
  id_token: Schema.optionalKey(Schema.String),
  expires_in: Schema.Number,
  scope: Schema.optionalKey(Schema.String),
})
export type Tokens = typeof TokensSchema.Type

const failure = (message: string) => new ProviderError({ message })
const signedOut = (message: string) => new ProviderError({ message, reason: "signed_out" })

export const isExpired = (token: AccessToken) => Date.now() >= token.expires_at_ms

const claims = (token: string): Record<string, any> | undefined => {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"))
  } catch {
    return undefined
  }
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return undefined
  }
}

/** The client ChatGPT issued for the account signed in at `path`, signed in now or not. */
export const loadRegistration = (path: string): Registration | undefined => {
  const saved = Schema.decodeUnknownOption(Registered)(readJson(path))
  if (saved._tag === "None") return undefined
  return { clientId: saved.value.client_id, ...(saved.value.email === undefined ? {} : { email: saved.value.email }) }
}

export const loadCredentials = (path: string) =>
  Effect.tryPromise({
    try: () => Bun.file(path).json(),
    catch: (error) => signedOut(`not signed in to ChatGPT: could not read ${path}: ${String(error)}`),
  }).pipe(
    Effect.flatMap((saved) =>
      Effect.mapError(Schema.decodeUnknownEffect(Credentials)(saved), () => {
        if (Schema.is(Registered)(saved)) return signedOut("not signed in to ChatGPT")
        const older = typeof saved === "object" && saved !== null && "account_id" in saved
        return signedOut(
          older
            ? `${path} is a sign-in from before sigma registered with ChatGPT; sign in again`
            : `${path} is not valid`,
        )
      }),
    ),
  )

const writeAtomically = (path: string, value: unknown) =>
  Effect.try({
    try: () => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const unfinished = `${path}.partial`
      writeFileSync(unfinished, JSON.stringify(value, null, 2), { mode: 0o600 })
      chmodSync(unfinished, 0o600)
      renameSync(unfinished, path)
    },
    catch: (error) => failure(`could not write ${path}: ${String(error)}`),
  })

export const saveCredentials = (path: string, credentials: Credentials) => writeAtomically(path, credentials)

/** Keeps only the registration: signed out, the next sign-in asks as the same client. */
export const saveRegistration = (path: string, registration: Registration) =>
  writeAtomically(path, {
    client_id: registration.clientId,
    ...(registration.email === undefined ? {} : { email: registration.email }),
  })

export const errorReason = (text: string) => {
  try {
    const body = JSON.parse(text)
    const message = body?.error_description ?? body?.error?.message ?? body?.error
    return typeof message === "string" ? `: ${message}` : ""
  } catch {
    return ""
  }
}

const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

/** Who is signed in, and on what plan when the token says. */
export const accountOf = (token: AccessToken & { readonly email?: string }) => {
  const found = claims(token.access_token)
  const email = token.email ?? found?.[PROFILE_CLAIM]?.email
  const plan = found?.[ACCOUNT_CLAIM]?.chatgpt_plan_type
  const parts = [
    ...(typeof email === "string" ? [email] : []),
    ...(typeof plan === "string" ? [`ChatGPT ${capitalized(plan)}`] : []),
  ]
  return parts.length === 0 ? undefined : parts.join(" · ")
}

export const requestTokens = (authBase: string, form: Record<string, string>, operation: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(`${authBase}/api/accounts/oauth/token`, {
          method: "POST",
          signal,
          headers: { accept: "application/json" },
          body: new URLSearchParams(form),
        }),
      catch: (error) => failure(`could not reach ChatGPT's sign-in: ${String(error)}`),
    })
    const text = yield* Effect.promise(() => response.text())
    const failed = `token ${operation} failed (${response.status}${errorReason(text)})`
    // OAuth turns a grant or client it will not take away with 400 or 401 (RFC 6749 5.2): signing in again is the fix.
    if (response.status === 400 || response.status === 401) return yield* signedOut(failed)
    if (!response.ok) return yield* failure(failed)
    return yield* Effect.try({ try: () => JSON.parse(text), catch: () => undefined }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(TokensSchema)),
      Effect.mapError(() => failure(`token ${operation} answered without the expected fields`)),
    )
  })

export const fromTokens = (registration: Registration, tokens: Tokens, previousRefreshToken?: string) =>
  Effect.gen(function* () {
    const refreshToken = tokens.refresh_token ?? previousRefreshToken
    if (!refreshToken) return yield* failure("the token response carried no refresh token")
    return {
      client_id: registration.clientId,
      ...(registration.email === undefined ? {} : { email: registration.email }),
      access_token: tokens.access_token,
      refresh_token: refreshToken,
      expires_at_ms: Date.now() + tokens.expires_in * 1000,
    } satisfies Credentials
  })

const registrationOf = (credentials: Credentials): Registration => ({
  clientId: credentials.client_id,
  ...(credentials.email === undefined ? {} : { email: credentials.email }),
})

export const refreshed = (credentials: Credentials, authBase: string) =>
  requestTokens(
    authBase,
    {
      grant_type: "refresh_token",
      client_id: credentials.client_id,
      refresh_token: credentials.refresh_token,
      resource: RESOURCE,
    },
    "refresh",
  ).pipe(
    Effect.mapError((error) =>
      error.reason === "signed_out"
        ? signedOut(`the ChatGPT sign-in expired; sign in again (${error.message})`)
        : failure(`could not refresh the ChatGPT sign-in (${error.message})`),
    ),
    Effect.flatMap((tokens) => fromTokens(registrationOf(credentials), tokens, credentials.refresh_token)),
  )

/**
 * Ends the sign-in at ChatGPT too (SIWC profiles and sessions: revoke the refresh token, then clear it here). One
 * ChatGPT did not take still ends here; the person can disconnect sigma in ChatGPT's settings.
 */
export const revoked = (credentials: Credentials, authBase: string) =>
  Effect.ignore(
    Effect.tryPromise((signal) =>
      fetch(`${authBase}/api/accounts/oauth/revoke`, {
        method: "POST",
        signal,
        body: new URLSearchParams({
          token: credentials.refresh_token,
          token_type_hint: "refresh_token",
          client_id: credentials.client_id,
        }),
      }),
    ),
  ).pipe(Effect.as(registrationOf(credentials)))
