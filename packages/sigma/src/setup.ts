import {
  authEnded,
  CannotInstall,
  CannotSignIn,
  installEnded,
  UnknownProvider,
  type AuthMethod,
  type AuthInteraction,
  type AuthResponse,
  type AuthState,
  type InstallState,
  type ProviderModels,
  type ProviderSnapshot,
} from "@sigma/protocol"
import {
  defaultModelOf,
  type InstallStep,
  type OwnProgram,
  type ProviderAccount,
  ProviderError,
  type ProviderInstance,
} from "@sigma/models"
import { Context, Effect, Fiber, Queue, Scope, Semaphore, Stream } from "effect"

/** Where every connection sees sign-ins, or installs: the last state of each provider's, then every change. */
export interface SetupLog<S> {
  /** Records a provider's state; watchers see it once it is recorded. */
  readonly record: (state: S) => Effect.Effect<void>
  readonly watch: Stream.Stream<S>
}

interface Flow {
  state: AuthState
  readonly responses: Queue.Queue<AuthResponse>
  fiber?: Fiber.Fiber<void>
  /** The callers whose connections are still open; the sign-in is cancelled when the last one closes. */
  owners: number
  /** Why the interaction shown now does not take an answer, from the provider. */
  refuses?: ((response: AuthResponse) => string | undefined) | undefined
}

/** The answer each interaction asks for. */
const ANSWERS: Record<AuthInteraction["_tag"], AuthResponse["_tag"]> = {
  browser: "callback",
  paste_code: "code",
  terminal: "terminal_exited",
}

const BEING_INSTALLED = (provider: string) => `${provider} is being installed; cancel the install or wait for it to end`

interface Install {
  state: InstallState
  fiber?: Fiber.Fiber<void>
}

export class Setup extends Context.Service<
  Setup,
  {
    readonly providers: (refresh: boolean) => Effect.Effect<ReadonlyArray<ProviderSnapshot>>
    readonly models: (refresh: boolean) => Effect.Effect<ReadonlyArray<ProviderModels>>
    /**
     * Starts the provider's sign-in, or joins the one running, for a caller that hands `owned` what ends its part in
     * it: run when the caller's connection closes, it cancels the sign-in once no caller's connection is left open.
     */
    readonly start: (
      provider: string,
      method: AuthMethod | undefined,
      owned: (release: Effect.Effect<void>) => Effect.Effect<void>,
    ) => Effect.Effect<AuthState, UnknownProvider | CannotSignIn>
    readonly respond: (
      provider: string,
      flow: string,
      response: AuthResponse,
    ) => Effect.Effect<{ readonly accepted: boolean; readonly message?: string }>
    readonly cancel: (provider: string, flow: string) => Effect.Effect<boolean>
    readonly logout: (provider: string) => Effect.Effect<ProviderSnapshot, UnknownProvider | CannotSignIn>
    readonly watch: Stream.Stream<AuthState>
    readonly install: (provider: string) => Effect.Effect<InstallState, UnknownProvider | CannotInstall>
    readonly cancelInstall: (provider: string) => Effect.Effect<boolean>
    readonly removeInstall: (provider: string) => Effect.Effect<ProviderSnapshot, UnknownProvider | CannotInstall>
    readonly watchInstalls: Stream.Stream<InstallState>
  }
>()("sigma/Setup") {
  /**
   * Sign-ins, installs, health and model lists over a home's providers, by id, with sign-in states recorded in `log`
   * and install states in `installLog`; sign-ins and installs end with the scope. A sign-in or an install holds `hold`
   * while it runs, so the server stays up for it with no client left to watch. A sign-in belongs to the connections
   * that started it, and ends cancelled once they have all closed, so one nobody can finish holds nothing for long.
   */
  static readonly make = (
    drivers: ReadonlyMap<string, ProviderInstance>,
    log: SetupLog<AuthState>,
    installLog: SetupLog<InstallState>,
    hold: Effect.Effect<void, never, Scope.Scope>,
  ) =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const flows = new Map<string, Flow>()
      const installs = new Map<string, Install>()
      // Every change to `flows` happens under this lock and only after the log recorded it: what any connection reads
      // from memory is recorded, and the log holds states in the order they happened. Once the lock is held the change
      // runs to its end: a recorded state is always installed, even when the caller that asked for it goes away.
      const lock = yield* Semaphore.make(1)
      const recording = <A, E, R>(change: Effect.Effect<A, E, R>) => lock.withPermits(1)(Effect.uninterruptible(change))

      const driverOf = (provider: string) =>
        Effect.suspend(() => {
          const driver = drivers.get(provider)
          return driver ? Effect.succeed(driver) : Effect.fail(new UnknownProvider({ provider }))
        })

      const snapshot = (id: string, driver: ProviderInstance, refresh: boolean) =>
        Effect.map(
          driver.health(refresh),
          (health): ProviderSnapshot => ({
            id,
            name: driver.name,
            driver: driver.kind,
            signIn: driver.signInMethods,
            health: {
              ...health,
              canInstall: driver.own !== undefined && health.status === "not_installed",
              canRemove: driver.own?.present() === true,
              checkedAt: Date.now(),
            },
            ephemeral: driver.once !== undefined,
          }),
        )

      /** Changes the provider's sign-in when `flow` is it and still runs; the flow it changed, if any. */
      const update = (provider: string, flow: string, change: Partial<AuthState>) =>
        recording(
          Effect.suspend((): Effect.Effect<Flow | undefined> => {
            const running = flows.get(provider)
            if (!running || running.state.flow !== flow || authEnded(running.state.phase)) {
              return Effect.succeed(undefined)
            }
            const { interaction: _, ...rest } = running.state
            const next: AuthState = { ...rest, ...change }
            return Effect.as(
              Effect.tap(log.record(next), () => Effect.sync(() => (running.state = next))),
              running,
            )
          }),
        )

      /** Records `state` as the provider's sign-in, with no flow of its own to run, and stops a sign-in it displaces. */
      const settle = (state: AuthState) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const displaced = yield* recording(
              Effect.gen(function* () {
                const responses = yield* Queue.unbounded<AuthResponse>()
                const before = flows.get(state.provider)
                yield* log.record(state)
                flows.set(state.provider, { state, responses, owners: 0 })
                return before !== undefined && !authEnded(before.state.phase) ? before : undefined
              }),
            )
            // A sign-in that started since the caller looked is over too: nothing can reach it any more.
            if (displaced?.fiber) yield* Fiber.interrupt(displaced.fiber)
          }),
        )

      const signIn = (provider: string, driver: ProviderAccount, method: AuthMethod, flow: Flow) =>
        Effect.gen(function* () {
          const id = flow.state.flow
          // A crash ends the sign-in failed too, or it would wait for every client until its connections close.
          const outcome = yield* Effect.result(
            Effect.catchDefect(
              driver.signIn(method, {
                // Set before the state that shows the interaction: no answer to it arrives earlier.
                show: (interaction, refuses) =>
                  Effect.suspend(() => {
                    flow.refuses = refuses
                    return Effect.asVoid(update(provider, id, { phase: "waiting", interaction }))
                  }),
                response: Queue.take(flow.responses),
              }),
              (defect) =>
                Effect.fail(new ProviderError({ message: defect instanceof Error ? defect.message : String(defect) })),
            ),
          )
          if (outcome._tag === "Failure") {
            yield* update(provider, id, { phase: "failed", message: outcome.failure.message })
            return
          }
          yield* update(provider, id, { phase: "verifying" })
          const health = yield* driver.health(true)
          yield* update(
            provider,
            id,
            health.status === "ready"
              ? { phase: "succeeded", ...(health.account ? { message: health.account } : {}) }
              : { phase: "failed", message: health.message ?? "still signed out" },
          )
        })

      // A committed `cancelled` always stops the sign-in it ended, even when the caller goes away. `start` forks a
      // flow's fiber under the lock, so the flow `update` changed has it; it is stopped outside the lock, so its own
      // last change can finish.
      const cancel = (provider: string, flow: string) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const cancelled = yield* update(provider, flow, { phase: "cancelled" })
            if (cancelled?.fiber) yield* Fiber.interrupt(cancelled.fiber)
            return cancelled !== undefined
          }),
        )

      /**
       * Changes the provider's install when `install` is it and still runs, and is in `phase` when one is named; the
       * install it changed, if any.
       */
      const updateInstall = (
        provider: string,
        install: string,
        change: Partial<InstallState>,
        phase?: InstallState["phase"],
      ) =>
        recording(
          Effect.suspend((): Effect.Effect<Install | undefined> => {
            const running = installs.get(provider)
            if (
              !running ||
              running.state.install !== install ||
              installEnded(running.state.phase) ||
              (phase !== undefined && running.state.phase !== phase)
            ) {
              return Effect.succeed(undefined)
            }
            // A fraction is only ever the download's, so each step says its own.
            const { fraction: _, ...rest } = running.state
            const next: InstallState = { ...rest, ...change }
            return Effect.as(
              Effect.tap(installLog.record(next), () => Effect.sync(() => (running.state = next))),
              running,
            )
          }),
        )

      const runInstall = (provider: string, driver: ProviderAccount, put: OwnProgram["install"], install: string) =>
        Effect.gen(function* () {
          // A step the log does not take is a cancelled install's, which stops there: the installer says `verifying`
          // before it moves the program in, and a cancel is refused from then on.
          const progress = (step: InstallStep) =>
            Effect.flatMap(updateInstall(provider, install, step), (changed) =>
              changed ? Effect.void : Effect.interrupt,
            )
          // A crash ends the install failed too, or it would run for every client until the server stops.
          const outcome = yield* Effect.result(
            Effect.catchDefect(put(progress), (defect) =>
              Effect.fail(new ProviderError({ message: defect instanceof Error ? defect.message : String(defect) })),
            ),
          )
          if (outcome._tag === "Failure") {
            yield* updateInstall(provider, install, { phase: "failed", message: outcome.failure.message })
            return
          }
          yield* updateInstall(provider, install, { phase: "verifying" })
          const health = yield* driver.health(true)
          yield* updateInstall(
            provider,
            install,
            health.status === "ready" || health.status === "signed_out"
              ? { phase: "succeeded", message: outcome.success }
              : { phase: "failed", message: health.message ?? `${provider} is ${health.status}` },
          )
        })

      return Setup.of({
        providers: (refresh) =>
          Effect.forEach([...drivers], ([id, driver]) => snapshot(id, driver, refresh), { concurrency: "unbounded" }),
        models: (refresh) =>
          Effect.forEach(
            [...drivers],
            ([id, driver]) =>
              Effect.gen(function* () {
                const models = yield* driver.models(refresh)
                const defaultModel = yield* defaultModelOf(driver)
                return {
                  provider: id,
                  ...(defaultModel === undefined ? {} : { defaultModel }),
                  models,
                }
              }),
            { concurrency: "unbounded" },
          ),
        start: (provider, method, owned) =>
          Effect.gen(function* () {
            const driver = yield* driverOf(provider)
            // Refused before its health is asked, which may run what keeps its sign-in.
            if (driver.signInRefused !== undefined) {
              return yield* new CannotSignIn({ provider, message: driver.signInRefused })
            }
            const installed = yield* driver.health(false)
            if (installed.status === "not_installed") {
              return yield* new CannotSignIn({ provider, message: installed.message ?? `${provider} is not installed` })
            }
            const chosen = method ?? driver.signInMethods[0]
            if (chosen === undefined || !driver.signInMethods.includes(chosen)) {
              return yield* new CannotSignIn({
                provider,
                message:
                  chosen === undefined
                    ? `${provider} has nothing to sign in to`
                    : `${provider} can't sign in by ${chosen}`,
              })
            }
            // A second start while one runs gets that one: the check and the install share the lock. The caller owns
            // the sign-in in the same step, so a caller that goes away while it starts still releases it.
            return yield* Effect.uninterruptible(
              Effect.gen(function* () {
                const flow = yield* recording(
                  Effect.gen(function* () {
                    const running = flows.get(provider)
                    if (running && !authEnded(running.state.phase)) {
                      running.owners += 1
                      return running
                    }
                    const flow: Flow = {
                      state: { provider, flow: crypto.randomUUID(), phase: "starting" },
                      responses: yield* Queue.unbounded<AuthResponse>(),
                      owners: 1,
                    }
                    yield* log.record(flow.state)
                    flows.set(provider, flow)
                    // Forked under the lock, so a cancel always finds its fiber; its first update waits for the lock.
                    flow.fiber = yield* Effect.forkIn(
                      Effect.scoped(Effect.andThen(hold, signIn(provider, driver, chosen, flow))),
                      scope,
                    )
                    return flow
                  }),
                )
                const { state } = flow
                // Outside the lock: a connection already closed releases at once, and a cancel takes the lock.
                yield* owned(
                  Effect.suspend(() => {
                    flow.owners -= 1
                    return flow.owners === 0 ? Effect.asVoid(cancel(provider, state.flow)) : Effect.void
                  }),
                )
                return state
              }),
            )
          }),
        // Read under the lock: a state is shown to watchers by its commit before `update` installs it here, so a caller
        // that answers a `waiting` it was just shown finds it once the update is done, not the `starting` before it.
        // An answer of another kind than the sign-in asks for, or one the provider says is not this sign-in's, is
        // refused, so the caller hears that nothing took it, and why when the provider says.
        respond: (provider, flow, response) =>
          recording(
            Effect.sync((): { accepted: boolean; message?: string } => {
              const running = flows.get(provider)
              if (!running || running.state.flow !== flow || running.state.phase !== "waiting")
                return { accepted: false }
              const asked = running.state.interaction?._tag
              if (asked === undefined || ANSWERS[asked] !== response._tag) return { accepted: false }
              const refused = running.refuses?.(response)
              if (refused !== undefined) return { accepted: false, message: refused }
              return { accepted: Queue.offerUnsafe(running.responses, response) }
            }),
          ),
        cancel,
        logout: (provider) =>
          Effect.gen(function* () {
            const driver = yield* driverOf(provider)
            const running = flows.get(provider)
            if (running && !authEnded(running.state.phase)) yield* cancel(provider, running.state.flow)
            // Once signing out begins, every connection hears of it, even when the caller goes away.
            yield* Effect.uninterruptible(
              Effect.andThen(
                Effect.mapError(driver.signOut, (error) => new CannotSignIn({ provider, message: error.message })),
                settle({ provider, flow: crypto.randomUUID(), phase: "signed_out" }),
              ),
            )
            return yield* snapshot(provider, driver, true)
          }),
        watch: log.watch,
        install: (provider) =>
          Effect.gen(function* () {
            const driver = yield* driverOf(provider)
            if (driver.own === undefined) {
              return yield* new CannotInstall({ provider, message: `sigma cannot install ${provider} on this machine` })
            }
            const put = driver.own.install
            // A second start while one runs gets that one: the check and the install share the lock.
            return yield* recording(
              Effect.gen(function* () {
                const running = installs.get(provider)
                if (running && !installEnded(running.state.phase)) return running.state
                const install: Install = {
                  state: { provider, install: crypto.randomUUID(), phase: "downloading" },
                }
                yield* installLog.record(install.state)
                installs.set(provider, install)
                // Forked under the lock, so a cancel always finds its fiber; its first update waits for the lock.
                install.fiber = yield* Effect.forkIn(
                  Effect.scoped(Effect.andThen(hold, runInstall(provider, driver, put, install.state.install))),
                  scope,
                )
                return install.state
              }),
            )
          }),
        // Only a download is cancelled: once it verifies, the install runs to its end, so a cancel never leaves a
        // program behind it. A committed `cancelled` always stops the install it ended, and the install has removed
        // what it downloaded by the time this answers.
        cancelInstall: (provider) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const running = installs.get(provider)
              if (running === undefined) return false
              const cancelled = yield* updateInstall(
                provider,
                running.state.install,
                { phase: "cancelled" },
                "downloading",
              )
              if (cancelled?.fiber) yield* Fiber.interrupt(cancelled.fiber)
              return cancelled !== undefined
            }),
          ),
        removeInstall: (provider) =>
          Effect.gen(function* () {
            const driver = yield* driverOf(provider)
            const own = driver.own
            if (own === undefined) {
              return yield* new CannotInstall({ provider, message: `sigma installs no program for ${provider}` })
            }
            // Refused while this provider's install runs, to its end: after the program is moved in it still checks it.
            // The program refuses while any provider sharing it downloads.
            yield* recording(
              Effect.gen(function* () {
                const running = installs.get(provider)
                if (running && !installEnded(running.state.phase)) {
                  return yield* new CannotInstall({ provider, message: BEING_INSTALLED(provider) })
                }
                yield* Effect.mapError(own.remove, (error) => new CannotInstall({ provider, message: error.message }))
              }),
            )
            return yield* snapshot(provider, driver, true)
          }),
        watchInstalls: installLog.watch,
      })
    })
}
