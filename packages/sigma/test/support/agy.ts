import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { AgySettings } from "@sigma/agy"
import { DEADLINE, deadline, endFakesLeftRunning } from "./raw.ts"

const FIXTURES = join(import.meta.dir, "../../../../fixtures/agy")
const EXECUTABLE = join(import.meta.dir, "fake-agy")

/**
 * The agy a test's server has unless the test brings its own: the fake `agy`, probing as signed in with its models. No
 * test reaches a real agy.
 */
export const defaultAgy = (home: string): AgySettings => ({
  executable: EXECUTABLE,
  env: { FAKE_AGY_FIXTURE: join(FIXTURES, "models.ndjson"), FAKE_AGY_DIR: join(home, "fake-agy") },
})

/** The fake `agy` playing one `fixtures/agy` journey, one recorded process per spawn, and what sigma sent it. */
export class FakeAgy {
  readonly dir = mkdtempSync("/tmp/sigma-agy-")
  readonly #waiters = new Set<() => void>()
  /** The fake pings this socket after each line it logs, and its connection closes when it exits. */
  readonly #pings = Bun.listen({
    unix: join(this.dir, "log.sock"),
    socket: { data: () => this.#wake(), close: () => this.#wake() },
  })

  /** `probe` is the journey each account probe plays; a list plays one to each probe in turn, its last to the rest. */
  constructor(
    readonly journey: string,
    readonly probe: string | ReadonlyArray<string> = "models",
    readonly login = "login",
  ) {}

  get options(): AgySettings {
    return {
      executable: EXECUTABLE,
      env: {
        FAKE_AGY_FIXTURE: join(FIXTURES, `${this.journey}.ndjson`),
        FAKE_AGY_PROBE: [this.probe]
          .flat()
          .map((probe) => join(FIXTURES, `${probe}.ndjson`))
          .join(","),
        FAKE_AGY_LOGIN: join(FIXTURES, `${this.login}.ndjson`),
        FAKE_AGY_DIR: this.dir,
      },
    }
  }

  log(): Array<any> {
    try {
      return readFileSync(join(this.dir, "log.ndjson"), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line))
    } catch {
      return []
    }
  }

  /** What sigma sent the conversation's processes (not the account's probes), in order. */
  received(method?: string): Array<any> {
    return this.log()
      .filter((entry) => entry.received !== undefined && entry.probe === undefined && entry.login === undefined)
      .map((entry) => ({ spawn: entry.spawn, ...entry.received }))
      .filter((frame) => method === undefined || frame.method === method)
  }

  /** What sigma's MCP server, its bridge, answered agy, in order. */
  mcpAnswers(): Array<any> {
    return this.log()
      .filter((entry) => entry.mcp !== undefined)
      .map((entry) => entry.mcp)
  }

  /** The texts of each prompt sigma sent, in order. */
  prompts(): Array<string> {
    return this.received("session/prompt").map((frame) =>
      frame.params.prompt.map((part: { text?: string }) => part.text ?? "").join(""),
    )
  }

  spawns() {
    return this.log().filter((entry) => entry.argv && entry.probe === undefined && entry.login === undefined).length
  }

  /** Each `agy acp --login` sigma started: its arguments, its `SSH_CONNECTION`, and the lines sigma wrote it. */
  logins() {
    const log = this.log().filter((entry) => entry.login !== undefined)
    return [...new Set(log.map((entry) => entry.login as number))].map((login) => {
      const entries = log.filter((entry) => entry.login === login)
      const started = entries.find((entry) => entry.argv)!
      return {
        argv: started.argv as Array<string>,
        sshConnection: started.sshConnection as string | undefined,
        pasted: entries.filter((entry) => entry.pasted !== undefined).map((entry) => entry.pasted as string),
      }
    })
  }

  #wake() {
    for (const waiter of this.#waiters) waiter()
  }

  logged(predicate: (fake: FakeAgy) => boolean, ms = DEADLINE) {
    let check = () => {}
    return deadline(
      new Promise<void>((resolve) => {
        check = () => predicate(this) && resolve()
        this.#waiters.add(check)
        check()
      }),
      ms,
      "fake agy log condition",
    ).finally(() => this.#waiters.delete(check))
  }

  [Symbol.dispose]() {
    endFakesLeftRunning(this.log())
    this.#pings.stop(true)
    rmSync(this.dir, { recursive: true, force: true })
  }
}
