// What every connection to a kernel server sees of the home's sign-ins and installs: each provider's last state of
// each, committed to the `sigma.sign_ins` and `sigma.installs` documents before anyone sees it. A sign-in or an install
// runs in the server process, so one a server left unfinished cannot go on; the next server records it failed.
import type { Harness } from "@sigma/harness"
import { defineDoc, type JsonObject, type SessionDocToken } from "@sigma/kernel"
import { authEnded, type AuthState, installEnded, type InstallState } from "@sigma/protocol"
import { Effect, Stream } from "effect"
import type { SetupLog } from "./setup.ts"

type States = { states: { [provider: string]: JsonObject } }

// Stored as JSON: an AuthState, as `stored` reads it back.
export const SignInsDoc = defineDoc<States>({
  kind: "sigma.sign_ins",
  version: 1,
  scope: "session",
  initial: () => ({ states: {} }),
  checkpointWhen: () => true,
})

// Stored as JSON: an InstallState, as `stored` reads it back.
export const InstallsDoc = defineDoc<States>({
  kind: "sigma.installs",
  version: 1,
  scope: "session",
  initial: () => ({ states: {} }),
  checkpointWhen: () => true,
})

const stored = <S>(states: { readonly [provider: string]: JsonObject }) =>
  Object.values(states) as unknown as ReadonlyArray<S>

/**
 * Opens a log of one state per provider in `doc`, recording `stopped` of each state a previous server left unfinished.
 * Read-only, it changes nothing, and its watch shows the states as they were.
 */
const committedLog = <S extends { readonly provider: string }>(
  harness: Harness,
  readOnly: boolean,
  doc: SessionDocToken<States>,
  stopped: (state: S) => S | undefined,
): Effect.Effect<SetupLog<S>> =>
  Effect.gen(function* () {
    const { session } = harness
    if (!readOnly)
      yield* Effect.orDie(
        session.commit((tx) =>
          Effect.map(tx.doc(doc), (value) => {
            for (const state of stored<S>(value.states)) {
              const ended = stopped(state)
              if (ended !== undefined) value.states[state.provider] = ended as unknown as JsonObject
            }
          }),
        ),
      )
    return {
      record: (state) =>
        Effect.orDie(
          session.commit((tx) =>
            Effect.map(tx.doc(doc), (value) => {
              value.states[state.provider] = structuredClone(state) as unknown as JsonObject
            }),
          ),
        ),
      // A watcher that falls behind sees each provider's latest state, not every one it passed through.
      watch: Stream.unwrap(
        Effect.gen(function* () {
          const watch = yield* Effect.orDie(session.watchDoc(doc))
          if (watch === undefined) {
            // Never written here, and read-only nothing will: the watch shows no states and stays open.
            if (readOnly) return Stream.never
            return Stream.die(new Error(`${doc.definition.kind} is created when the server opens`))
          }
          let seen = new Map(stored<S>(watch.value.states).map((state) => [state.provider, JSON.stringify(state)]))
          const changed = (states: { readonly [provider: string]: JsonObject }) => {
            const now = new Map(stored<S>(states).map((state) => [state.provider, JSON.stringify(state)]))
            const fresh = stored<S>(states).filter((state) => now.get(state.provider) !== seen.get(state.provider))
            seen = now
            return fresh
          }
          return Stream.concat(
            Stream.fromIterable(stored<S>(watch.value.states)),
            watch.changes.pipe(
              Stream.orDie,
              Stream.flatMap((change) => Stream.fromIterable(changed(change.value.states))),
            ),
          )
        }),
      ),
    }
  })

/** The home's sign-in log, ending the sign-ins a previous server left unfinished. */
export const committedSignIns = (harness: Harness, readOnly: boolean) =>
  committedLog<AuthState>(harness, readOnly, SignInsDoc, (state) =>
    authEnded(state.phase)
      ? undefined
      : {
          provider: state.provider,
          flow: state.flow,
          phase: "failed",
          message: "the server stopped before this sign-in finished",
        },
  )

/** The home's install log, ending the installs a previous server left unfinished. */
export const committedInstalls = (harness: Harness, readOnly: boolean) =>
  committedLog<InstallState>(harness, readOnly, InstallsDoc, (state) =>
    installEnded(state.phase)
      ? undefined
      : {
          provider: state.provider,
          install: state.install,
          phase: "failed",
          message: "the server stopped before this install finished",
        },
  )
