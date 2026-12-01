// agy's own sign-in (D3): `agy acp --login` with `SSH_CONNECTION` set prints a Google link and reads what a person
// pastes back from its standard input, so sigma shows the link as a `paste_code` interaction and writes the answer
// to agy. agy exchanges it and keeps the tokens; sigma never sees them (L2). Measured on 1.5.21 over pipes: it prints
// "Open this link in a browser to log in with Google:", the link, then "Then paste the authorization code, or the
// full URL of the page you land on, and press Enter:". Without `SSH_CONNECTION` it opens a browser on the server's
// machine instead, which a person elsewhere cannot use.
import { ProviderError, type SignInFlow } from "@sigma/models"
import { tmpdir } from "node:os"
import { Effect } from "effect"
import { type AgySettings, commandOf, HEADLESS } from "./process.ts"

const LINK = /https:\/\/\S+/

const failure = (message: string) => new ProviderError({ message })

/** The last line agy wrote, to say why its sign-in failed. */
const lastLine = (said: string) =>
  said
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .at(-1)

/** Signs `agy` in by its own sign-in: the link to open, then the code a person pastes, until agy exits. */
export const signInToAgy = (settings: AgySettings, flow: SignInFlow) =>
  Effect.gen(function* () {
    const command = commandOf(settings, tmpdir(), HEADLESS)
    const child = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          Bun.spawn([command.executable, "acp", "--login", ...command.args], {
            cwd: command.cwd,
            env: command.env,
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
          }),
        catch: (error) => failure(`agy did not start: ${error instanceof Error ? error.message : String(error)}`),
      }),
      (child) => Effect.sync(() => child.kill()),
    )
    let said = ""
    const linked = Promise.withResolvers<string>()
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder()
      for await (const chunk of stream) {
        said += decoder.decode(chunk, { stream: true })
        const link = LINK.exec(said)?.[0]
        if (link !== undefined) linked.resolve(link)
      }
    }
    const output = Promise.all([read(child.stdout), read(child.stderr)])
    const exited = Effect.promise(() => output.then(() => child.exited))
    const ended = (code: number) =>
      code === 0 ? Effect.void : Effect.fail(failure(`agy's sign-in failed: ${lastLine(said) ?? `exit ${code}`}`))

    const first = yield* Effect.raceFirst(
      Effect.map(exited, (code) => ({ _tag: "exited" as const, code })),
      Effect.map(
        Effect.promise(() => linked.promise),
        (url) => ({ _tag: "link" as const, url }),
      ),
    )
    // Already signed in, agy exits without a link.
    if (first._tag === "exited") return yield* ended(first.code)
    yield* flow.show({ _tag: "paste_code", url: first.url })
    // Every pasted code goes to agy until it exits, so one agy asks for again can be answered.
    while (true) {
      const next = yield* Effect.raceFirst(
        Effect.map(exited, (code) => ({ _tag: "exited" as const, code })),
        Effect.map(flow.response, (response) => ({ _tag: "response" as const, response })),
      )
      if (next._tag === "exited") return yield* ended(next.code)
      if (next.response._tag !== "code") continue
      child.stdin.write(`${next.response.text.trim()}\n`)
      child.stdin.flush()
    }
  }).pipe(Effect.scoped)
