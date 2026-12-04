// A ChatGPT sign-in sigma does not keep: the command a provider's `credential_command` names prints an access token,
// and sigma runs it again once that token has expired or ChatGPT turned it down. Whatever answers the command owns the
// sign-in and may share it with other homes, so sigma never refreshes it, revokes it or writes it down.
import { Effect, Option, Schema, Semaphore } from "effect"
import { ProviderError, type Health } from "../kind.ts"
import { AccessToken, accountOf, isExpired } from "./credentials.ts"
import type { ChatGptAuth } from "./index.ts"

const signedOut = (message: string) => new ProviderError({ message, reason: "signed_out" })

const decode = (text: string) => {
  try {
    return Schema.decodeUnknownOption(AccessToken)(JSON.parse(text))
  } catch {
    return Option.none()
  }
}

/**
 * Runs `command` once and reads the token it prints, `{"access_token", "expires_at_ms"}`. A command that cannot start,
 * exits non-zero or prints anything else leaves the provider signed out, saying so with its first line on stderr.
 */
export const tokenFrom = (command: ReadonlyArray<string>) => {
  const named = `\`${command.join(" ")}\``
  return Effect.tryPromise({
    try: async (signal) => {
      const child = Bun.spawn([...command], { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal })
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      return { code, stdout, stderr }
    },
    catch: (error) => signedOut(`could not run ${named}: ${error instanceof Error ? error.message : String(error)}`),
  }).pipe(
    Effect.flatMap(({ code, stdout, stderr }) => {
      const said = stderr
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line !== "")
      const why = said === undefined ? "" : `: ${said}`
      if (code !== 0) return Effect.fail(signedOut(`${named} failed (exit ${code})${why}`))
      const token = decode(stdout)
      return Option.isSome(token)
        ? Effect.succeed(token.value)
        : Effect.fail(signedOut(`${named} printed no {"access_token", "expires_at_ms"}${why}`))
    }),
  )
}

/** The sign-in half of an instance whose `credential_command` is `command`. */
export const commandSignIn = Effect.fnUntraced(function* (command: ReadonlyArray<string>) {
  const named = `\`${command.join(" ")}\``
  // One run at a time, so the requests that find no token wait for the same answer.
  const running = yield* Semaphore.make(1)
  let held: AccessToken | undefined
  // The token ChatGPT last turned down twice: never used again, and listed signed out while the command prints it.
  let turnedDown: string | undefined
  const usable = (token: AccessToken | undefined, unlike?: AccessToken): token is AccessToken =>
    token !== undefined &&
    !isExpired(token) &&
    token.access_token !== turnedDown &&
    token.access_token !== unlike?.access_token
  const asked = Effect.tap(tokenFrom(command), (token) => Effect.sync(() => (held = token)))
  const refusal = `this provider's credential comes from its credential_command, ${named}, so sigma does not sign it in or out`

  const auth: ChatGptAuth = {
    signedIn: running.withPermits(1)(Effect.suspend(() => (usable(held) ? Effect.succeed(held) : asked))),
    afterRejection: (rejected) =>
      running.withPermits(1)(Effect.suspend(() => (usable(held, rejected) ? Effect.succeed(held) : asked))),
    settle: (token, refused) => {
      if (refused !== undefined) turnedDown = token.access_token
      else if (token.access_token === turnedDown) turnedDown = undefined
    },
    headers: (token) => ({ authorization: `Bearer ${token.access_token}` }),
  }

  const health: Effect.Effect<Health> = Effect.match(auth.signedIn, {
    onFailure: (error): Health => ({ status: "signed_out", message: error.message }),
    onSuccess: (token): Health => {
      const account = accountOf(token)
      if (token.access_token === turnedDown)
        return {
          status: "signed_out",
          message: `ChatGPT turned down the token ${named} prints`,
          ...(account ? { account } : {}),
        }
      return { status: "ready", ...(account ? { account } : {}) }
    },
  })

  return {
    auth,
    health,
    signInMethods: [],
    signInRefused: refusal,
    signIn: () => Effect.fail(new ProviderError({ message: refusal })),
    signOut: Effect.fail(new ProviderError({ message: refusal })),
  }
})
