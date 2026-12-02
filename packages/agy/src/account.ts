// An `agy` instance's account: ready when `agy` answers `initialize` and opens a session, with the models and thinking
// levels that session lists (D16), and not installed when there is no agy to start. Signing in and out is `agy`'s own:
// sigma runs its sign-in and passes it the code a person pasted, and asks it to log out; it never holds Google's
// tokens. Sigma installs its own agy when PATH has none (`install.ts`).
import { type Health, type ModelInfo, type ProviderAccount, ProviderError } from "@sigma/models"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Semaphore } from "effect"
import { INITIALIZE, type Json, signedOut, startAcp } from "./acp.ts"
import type { AgyInstallation } from "./install.ts"
import { signInToAgy } from "./login.ts"
import { type AgySettings, commandOf, isInstalled, missing } from "./process.ts"

/**
 * How long a probe waits for `agy`. Measured on 1.5.13: `initialize` answers in 0.1 to 1.2 s and `session/new` in 1.3
 * to 2.2 s after it; a tripwire well past both.
 */
const PATIENCE_MS = 30_000

interface Probed {
  readonly health: Health
  readonly models: ReadonlyArray<ModelInfo>
}

/** The values and names of one of a session's `configOptions`. */
const optionsOf = (configOptions: ReadonlyArray<Json>, id: string) =>
  (configOptions.find((option) => option.id === id)?.options ?? []) as ReadonlyArray<{ value: string; name?: string }>

/** The models a new session lists, each with the thinking levels it lists (F20). */
const modelsOf = (session: Json): ReadonlyArray<ModelInfo> => {
  const configOptions = (session.configOptions ?? []) as ReadonlyArray<Json>
  const levels = optionsOf(configOptions, "thought_level").map((level) => level.value)
  return optionsOf(configOptions, "model").map((model) => ({
    id: model.value,
    name: model.name || model.value,
    efforts: levels,
  }))
}

/**
 * Asks a new `agy acp` of `settings` what `ask` asks, in a folder of its own, within `PATIENCE_MS`; the process and
 * the folder go once it answers or fails.
 */
const askAgy = <A>(settings: AgySettings, ask: (acp: ReturnType<typeof startAcp>, cwd: string) => Promise<A>) => {
  const cwd = mkdtempSync(join(tmpdir(), "sigma-agy-probe-"))
  const acp = startAcp(commandOf(settings, cwd))
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`agy did not answer within ${PATIENCE_MS / 1000} seconds`)), PATIENCE_MS)
  })
  return Promise.race([ask(acp, cwd), late]).finally(() => {
    clearTimeout(timer)
    acp.kill()
    rmSync(cwd, { recursive: true, force: true })
  })
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const probe = (settings: AgySettings): Promise<Probed> => {
  const gone = missing(settings)
  if (gone !== undefined) return Promise.resolve({ health: { status: "not_installed", message: gone }, models: [] })
  return askAgy(settings, async (acp, cwd): Promise<Probed> => {
    const initialized = await acp.call("initialize", INITIALIZE)
    if (initialized.error) throw new Error(initialized.error.message)
    const version = initialized.result?.agentInfo?.version as string | undefined
    const known = version === undefined ? {} : { version }
    const made = await acp.call("session/new", { cwd, mcpServers: [] })
    if (signedOut(made))
      return { health: { status: "signed_out", message: "not signed in to agy", ...known }, models: [] }
    if (made.error) throw new Error(made.error.message)
    void acp.call("session/close", { sessionId: made.result?.sessionId })
    return { health: { status: "ready", ...known }, models: modelsOf(made.result ?? {}) }
  }).catch((error): Probed => ({ health: { status: "unavailable", message: reasonOf(error) }, models: [] }))
}

/**
 * Asks `agy` to log out (its ACP `logout`); why it could not, if it could not. It waits `PATIENCE_MS`, a tripwire: on
 * 1.5.21, signed out, `initialize` answered in 62 to 71 ms and `logout` in 28 ms to 1.3 s (the first of five); signed
 * in, `sigma logout` took 1.2 s end to end, starting agy included.
 */
const logOut = (settings: AgySettings): Promise<string | undefined> => {
  const absent = missing(settings)
  if (absent !== undefined) return Promise.resolve(absent)
  return askAgy(settings, async (acp) => {
    const initialized = await acp.call("initialize", INITIALIZE)
    if (initialized.error) return `agy did not start: ${initialized.error.message}`
    const answer = await acp.call("logout", {})
    return answer.error ? `agy could not log out: ${answer.error.message}` : undefined
  }).catch((error) => `agy could not log out: ${reasonOf(error)}`)
}

/**
 * The account of the `agy` `settings` start; the probe's answer is kept until a refresh or its executable changes.
 * Sigma's `own` agy is offered when `settings` name no executable of their own.
 */
export const agyAccount = (settings: AgySettings, own?: AgyInstallation): ProviderAccount => {
  const probing = Semaphore.makeUnsafe(1)
  let probed: Probed | undefined
  let probedGeneration: number | undefined
  const probedNow = (refresh: boolean) =>
    probing.withPermits(1)(
      Effect.suspend(() => {
        // Capture before the probe: a change while it runs makes this answer stale on the next read.
        const generation = settings.executable === undefined ? own?.generation() : undefined
        if (
          probed &&
          !refresh &&
          probedGeneration === generation &&
          (probed.health.status === "not_installed") === (missing(settings) !== undefined)
        )
          return Effect.succeed(probed)
        return Effect.tap(
          Effect.promise(() => probe(settings)),
          (found) =>
            Effect.sync(() => {
              probed = found
              probedGeneration = generation
            }),
        )
      }),
    )
  const forget = Effect.sync(() => (probed = undefined))
  return {
    kind: "agy",
    name: "agy",
    health: (refresh) => Effect.map(probedNow(refresh), (found) => found.health),
    models: (refresh) => Effect.map(probedNow(refresh), (found) => found.models),
    signInMethods: ["paste_code"],
    signIn: (method, flow) =>
      method === "paste_code"
        ? Effect.ensuring(signInToAgy(settings, flow), forget)
        : Effect.fail(new ProviderError({ message: `agy can't sign in by ${method}` })),
    signOut: Effect.ensuring(
      Effect.flatMap(
        Effect.promise(() => logOut(settings)),
        (failed) => (failed === undefined ? Effect.void : Effect.fail(new ProviderError({ message: failed }))),
      ),
      forget,
    ),
    ...(own === undefined || settings.executable !== undefined
      ? {}
      : {
          own: {
            ...own,
            // An agy on PATH is the machine's own, and sigma installs none beside it.
            install: (progress) =>
              Effect.suspend(() =>
                isInstalled(settings) ? Effect.succeed("agy is installed") : own.install(progress),
              ),
          },
        }),
  }
}
