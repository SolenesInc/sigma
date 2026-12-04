import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { OpenAiOptions } from "../../src/providers.ts"
import type { Home } from "../../src/home.ts"
import shipped from "../../../models/src/chatgpt/models.json" with { type: "json" }

const FIXTURES = join(import.meta.dir, "../../../../fixtures/openai")
export const ACCOUNT = "acct-test"
/** The client the fake ChatGPT issues sigma at its first sign-in. */
export const CLIENT = "oaiapp_test"
export const EMAIL = "ada@example.com"
const ANY = "<any>"

/**
 * The model the recordings were made on, as ChatGPT listed it then: it takes sigma's tools directly. ChatGPT lists it
 * no longer, so neither does the list sigma ships.
 */
export const RECORDED_MODEL = {
  slug: "gpt-5.5",
  display_name: "GPT-5.5",
  description: "Legacy coding model.",
  visibility: "list",
  priority: 0,
  context_window: 272000,
  default_reasoning_level: "medium",
  supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }, { effort: "xhigh" }],
}

/** A model the list sigma ships has, so a run finds it without asking ChatGPT, as one must whose sign-in fails. */
export const SHIPPED_MODEL = shipped.models[0]!.slug

/** What the fake ChatGPT lists unless a test says otherwise: the recordings' model first, then the list sigma ships. */
export const FAKE_MODELS = { models: [RECORDED_MODEL, ...shipped.models] }

type Reply =
  | { readonly http: { status: number; body: unknown } }
  | {
      readonly events: Array<unknown>
      readonly hold?: boolean
      readonly crlfSplit?: boolean
      /** Sends the events only once this settles, as a model still thinking. */
      readonly gate?: Promise<void>
    }

export interface Received {
  readonly path: string
  readonly headers: Headers
  readonly body: string
}

export const accessToken = (label: string) => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return [
    part({ alg: "none" }),
    part({
      label,
      "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT, chatgpt_plan_type: "plus" },
      "https://api.openai.com/profile": { email: EMAIL },
    }),
    "signature",
  ].join(".")
}

export const matches = (actual: unknown, expected: unknown): boolean => {
  if (expected === ANY) return true
  if (Array.isArray(expected))
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matches(actual[i], e))
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual)) return false
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)])
    return [...keys].every((key) => matches((actual as any)[key], (expected as any)[key]))
  }
  return actual === expected
}

const renamed = (line: string, tools: Readonly<Record<string, string>>) =>
  Object.entries(tools).reduce(
    (text, [from, to]) => text.replaceAll(`"name":${JSON.stringify(from)}`, `"name":${JSON.stringify(to)}`),
    line,
  )

/** The person's own skills folder, `~/.agents/skills`, that a test server on `home` reads. */
export const personalSkills = (home: string) => join(home, "person", ".agents", "skills")
export class FakeOpenAi {
  readonly received: Array<Received> = []
  private readonly replies: Array<Reply> = []
  private readonly tokens: Array<unknown> = []
  /** Token requests answered with these statuses first, as a sign-in service that is down for a moment. */
  private readonly tokenOutages: Array<number> = []
  private readonly held = new Set<ReadableStreamDefaultController<Uint8Array>>()
  private readonly abandoned = Promise.withResolvers<void>()
  private readonly awaited: Array<{ count: number; resolve: () => void }> = []
  private readonly server: ReturnType<typeof Bun.serve>
  /** ChatGPT's models; undefined answers the ask with a 500, as a ChatGPT that is down. */
  modelList: unknown = FAKE_MODELS
  /** ChatGPT answers each ask for its models once this settles. */
  modelsHeld: Promise<void> = Promise.resolve()
  /** Settles when sigma first asks for the models. */
  readonly modelsAsked = Promise.withResolvers<void>()
  onResponse: (body: unknown) => void = () => undefined

  constructor(port = 0) {
    // Listen on the address sigma dials. Bun.serve's default, every address ([::]:port), leaves 127.0.0.1:port free
    // for another process to bind, and that listener then takes sigma's requests.
    this.server = Bun.serve({ hostname: "127.0.0.1", port, fetch: (request) => this.answer(request) })
  }

  get base() {
    return `http://127.0.0.1:${this.server.port}`
  }

  options() {
    return (home: Home) =>
      (id: string): OpenAiOptions => ({
        authPath: join(home.dir, "auth", `${id}.json`),
        modelsPath: join(home.dir, "cache", `${id}-models.json`),
        authBase: this.base,
        baseUrl: this.base,
        claudeConfig: join(home.dir, "claude"),
        personalSkills: personalSkills(home.dir),
      })
  }

  /**
   * Serves a recorded exchange and answers what each request should be. `tools` renames the tools it names, for a
   * server whose tools have other names than the recording's. Its replies wait for `gate` when there is one.
   */
  play(fixture: string, tools: Readonly<Record<string, string>> = {}, gate?: Promise<void>) {
    const expected: Array<unknown> = []
    const replies: Array<Array<any>> = []
    const held = new Set<number>()
    for (const line of readFileSync(join(FIXTURES, `${fixture}.ndjson`), "utf8").split("\n")) {
      if (line.trim() === "") continue
      const parsed = JSON.parse(renamed(line, tools))
      if (parsed.type === "expect_outbound") {
        expected.push(parsed.frame)
        replies.push([])
      } else if (parsed.type === "emit_inbound") replies.at(-1)!.push(parsed.frame)
      else if (parsed.type === "hold_open") held.add(replies.length - 1)
    }
    replies.forEach((frames, index) =>
      this.replies.push(
        frames[0]?.http
          ? { http: frames[0].http }
          : { events: frames, hold: held.has(index), ...(gate === undefined ? {} : { gate }) },
      ),
    )
    return expected
  }

  reply(reply: Reply) {
    this.replies.push(reply)
  }

  /** The next exchange or refresh is answered `status`, before any tokens. */
  tokenOutage(status: number) {
    this.tokenOutages.push(status)
  }

  /** The tokens of the next exchange or refresh. */
  issueTokens(label: string, expiresIn: number) {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
    this.tokens.push({
      access_token: accessToken(label),
      refresh_token: `${label}-refresh`,
      id_token: [part({ alg: "none" }), part({ email: EMAIL, sub: "user-test" }), "signature"].join("."),
      expires_in: expiresIn,
      scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    })
  }

  responses() {
    return this.received.filter((request) => request.path === "/responses")
  }

  requested(count: number) {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.awaited.push({ count, resolve })
    this.settleAwaited()
    return promise
  }

  private settleAwaited() {
    const received = this.responses().length
    for (const waiter of this.awaited) if (received >= waiter.count) waiter.resolve()
  }

  private async answer(request: Request) {
    const path = new URL(request.url).pathname
    const body = await request.text()
    this.received.push({ path, headers: request.headers, body })
    if (path === "/models") {
      this.modelsAsked.resolve()
      await this.modelsHeld
      return this.modelList ? Response.json(this.modelList) : Response.json({ error: "down" }, { status: 500 })
    }
    if (path === "/api/accounts/oauth/revoke") return new Response(null, { status: 200 })
    if (path === "/api/accounts/oauth/token") {
      const outage = this.tokenOutages.shift()
      if (outage !== undefined) return Response.json({ error: "temporarily_unavailable" }, { status: outage })
      const tokens = this.tokens.shift()
      return tokens ? Response.json(tokens) : Response.json({ error: "invalid_grant" }, { status: 400 })
    }
    if (path === "/responses") {
      this.onResponse(JSON.parse(body))
      this.settleAwaited()
    }
    const reply = this.replies.shift()
    if (!reply) return Response.json({ error: { message: "no reply scripted" } }, { status: 500 })
    if ("http" in reply)
      return reply.http.body === ""
        ? new Response(null, { status: reply.http.status })
        : Response.json(reply.http.body, { status: reply.http.status })
    const encoder = new TextEncoder()
    if (reply.crlfSplit) {
      const pieces = reply.events.flatMap((event) => [`data: ${JSON.stringify(event)}\r\n\r`, "\n"])
      const split = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
          // clock: spaces the pieces so they reach sigma as separate reads; a slower machine only merges fewer
          await Bun.sleep(5)
          const piece = pieces.shift()
          if (piece === undefined) controller.close()
          else controller.enqueue(encoder.encode(piece))
        },
      })
      return new Response(split, { headers: { "content-type": "text/event-stream" } })
    }
    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        await reply.gate
        for (const event of reply.events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        if (reply.hold) {
          this.held.add(controller)
          request.signal.addEventListener("abort", () => {
            this.held.delete(controller)
            this.abandoned.resolve()
          })
        } else controller.close()
      },
      cancel: () => undefined,
    })
    return new Response(stream, { headers: { "content-type": "text/event-stream" } })
  }

  get heldStreamAbandoned() {
    return this.abandoned.promise
  }

  async [Symbol.asyncDispose]() {
    for (const controller of this.held) controller.close()
    await this.server.stop(true)
  }
}

/** A provider's `credential_command`, which answers what the test last told it to and counts its runs. */
export class FakeCredentialCommand {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true })
  }

  /** What `credential_command` names. */
  get command(): [string, ...Array<string>] {
    return [process.execPath, join(import.meta.dir, "credential-command.ts"), this.dir]
  }

  /** Its next runs print the token labelled `label`, expiring at `expiresAt`. */
  answers(label: string, expiresAt = Date.now() + 3_600_000) {
    this.next({ stdout: JSON.stringify({ access_token: accessToken(label), expires_at_ms: expiresAt }) })
  }

  /** Its next runs print `stdout` and `stderr`, then exit `exit`. */
  next(answer: { stdout?: string; stderr?: string; exit?: number }) {
    writeFileSync(join(this.dir, "answer.json"), JSON.stringify(answer))
  }

  get runs() {
    const path = join(this.dir, "runs")
    return existsSync(path) ? readFileSync(path, "utf8").split("\n").length - 1 : 0
  }
}

export const signIn = async (home: Home, label = "first", expiresAt = Date.now() + 3_600_000) =>
  Bun.write(
    join(home.dir, "auth", "openai.json"),
    JSON.stringify({
      access_token: accessToken(label),
      refresh_token: `${label}-refresh`,
      expires_at_ms: expiresAt,
      client_id: CLIENT,
    }),
  )
