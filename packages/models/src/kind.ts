// A provider kind: one way to reach models, such as ChatGPT, Claude Code or the script. Each instance a home names is
// opened from its kind with that instance's settings, and answers how it is signed in, which models it has, and how
// to sign in and out. An instance whose conversations the harness runs also gives the `Provider` behind the `Models`
// seam; Claude Code runs its own loop and gives none.
import { Effect, Schema, type Scope } from "effect"
import type { Provider } from "./models.ts"
import type { Usage } from "./types.ts"

/** not_installed: the provider's program is not on this machine. */
export type ProviderStatus = "ready" | "signed_out" | "unavailable" | "not_installed"

export interface Health {
  readonly status: ProviderStatus
  readonly version?: string
  /** Who it is signed in as, and on what plan. */
  readonly account?: string
  /** Why it is not ready, or what to do about it. */
  readonly message?: string
}

export interface ModelInfo {
  readonly id: string
  readonly name: string
  readonly description?: string
  /** The reasoning efforts it takes, least first. */
  readonly efforts: ReadonlyArray<string>
  readonly defaultEffort?: string
  readonly contextWindow?: number
}

/**
 * browser: a browser signs in and calls back to the server's machine, or a person pastes the address a browser
 * elsewhere ended on. terminal: the provider's own sign-in command runs in a terminal on the server's machine.
 * paste_code: a browser anywhere signs in, and a person pastes back the code it shows.
 */
export type SignInMethod = "browser" | "terminal" | "paste_code"

export type SignInInteraction =
  | { readonly _tag: "browser"; readonly url: string }
  | { readonly _tag: "paste_code"; readonly url: string }
  | {
      readonly _tag: "terminal"
      readonly command: ReadonlyArray<string>
      readonly env: { readonly [name: string]: string }
    }

export type SignInResponse =
  | { readonly _tag: "callback"; readonly url: string }
  | { readonly _tag: "terminal_exited"; readonly success: boolean }
  | { readonly _tag: "code"; readonly text: string }

/** How a sign-in reaches the person: what to show them, and what they answered. */
export interface SignInFlow {
  /** Shows `interaction`; `refuses` says why an answer is not this sign-in's, so it is refused before it is taken. */
  readonly show: (
    interaction: SignInInteraction,
    refuses?: (response: SignInResponse) => string | undefined,
  ) => Effect.Effect<void>
  readonly response: Effect.Effect<SignInResponse>
}

export class ProviderError extends Schema.TaggedError<ProviderError>()("ProviderError", {
  message: Schema.String,
  /** `signed_out`: the account is gone, and only signing in again helps. */
  reason: Schema.optionalKey(Schema.Literal("signed_out")),
}) {}

/** Sigma's own copy of a provider's program, which runs when the machine has none of its own. */
export interface OwnProgram {
  /**
   * Puts the program on this machine, telling `progress` each step, and says what it installed, such as `agy 1.5.21`;
   * done at once when a program is already there. An interrupted or failed install leaves no program behind.
   */
  readonly install: (progress: (step: InstallStep) => Effect.Effect<void>) => Effect.Effect<string, ProviderError>
  /** Removes sigma's copy, and never a program of the machine's own; done at once when there is none. */
  readonly remove: Effect.Effect<void, ProviderError>
  /** Whether sigma's copy is there. */
  readonly present: () => boolean
}

/** How far an install has come: downloading, with how much has arrived when the size is known, then verifying. */
export type InstallStep =
  | { readonly phase: "downloading"; readonly fraction?: number }
  | { readonly phase: "verifying" }

/** What every instance answers, whatever runs its conversations. */
export interface ProviderAccount {
  /** The kind it was opened from: the `driver` a home's config names. */
  readonly kind: string
  /** What people see it called: the kind's own name, such as Claude or ChatGPT, unless the home's config names it. */
  readonly name: string
  /** True when a selection naming no model is the provider's own choice; otherwise it gets the first model listed. */
  readonly picksItsOwnModel?: boolean
  readonly health: (refresh: boolean) => Effect.Effect<Health>
  /** Best first. */
  readonly models: (refresh: boolean) => Effect.Effect<ReadonlyArray<ModelInfo>>
  /** The first one preferred; empty when there is nothing to sign in to. */
  readonly signInMethods: ReadonlyArray<SignInMethod>
  /** Why it has no way to sign in, when something other than sigma keeps its sign-in. */
  readonly signInRefused?: string
  readonly signIn: (method: SignInMethod, flow: SignInFlow) => Effect.Effect<void, ProviderError>
  readonly signOut: Effect.Effect<void, ProviderError>
  /** Sigma's own copy of the provider's program; absent when sigma cannot put one on this machine. */
  readonly own?: OwnProgram
}

/**
 * The model a selection naming none gets: the first the account lists, as Codex picks ChatGPT's, since a provider
 * retires models; undefined when the provider picks its own.
 */
export const defaultModelOf = (account: ProviderAccount): Effect.Effect<string | undefined> =>
  account.picksItsOwnModel ? Effect.succeed(undefined) : Effect.map(account.models(false), (models) => models[0]?.id)

/** One prompt for an ephemeral run: answered with no tools, outside any conversation, and kept nowhere. */
export interface OnceRequest {
  /** Absent for the provider's own choice. */
  readonly model?: string
  readonly effort?: string
  /** The whole system prompt, in place of the provider's own. */
  readonly system?: string
  readonly prompt: string
  /** A JSON Schema the answer must match. */
  readonly schema?: Record<string, unknown>
  /** The most turns the provider may take; absent for its own limit. */
  readonly maxTurns?: number
}

export interface OnceAnswer {
  readonly text: string
  /**
   * The value a schema asked for, when the provider returns one of its own, as Claude Code's structured output; absent,
   * the text is that value as JSON. The caller checks it against the schema.
   */
  readonly output?: unknown
  /** The model that answered, as the provider names it. */
  readonly model: string
  /** The turns the provider took, as it counts them. */
  readonly turns: number
  readonly usage: Usage
}

export interface ProviderInstance extends ProviderAccount {
  /** The name conversations select it by, such as `openai-work`. */
  readonly id: string
  /** The `Models` seam's provider for this instance, named by `id`; absent when the provider runs its own loop. */
  readonly provider?: Provider
  /** Answers one prompt for an ephemeral run; absent when the provider cannot. */
  readonly once?: (request: OnceRequest) => Effect.Effect<OnceAnswer, ProviderError>
}

export interface ProviderKind<Settings> {
  readonly kind: string
  readonly open: (id: string, settings: Settings) => Effect.Effect<ProviderInstance, never, Scope.Scope>
}

export const nothingToSignIn = {
  signInMethods: [],
  signIn: () => Effect.fail(new ProviderError({ message: "there is nothing to sign in to" })),
  signOut: Effect.fail(new ProviderError({ message: "there is nothing to sign out of" })),
} satisfies Pick<ProviderAccount, "signInMethods" | "signIn" | "signOut">
