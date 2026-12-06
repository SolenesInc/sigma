// A hosted run with no harness: a scripted adapter whose connection the test speaks for, over a Harness on real
// SQLite. No wire test can reach a second adapter yet, so the tests on it hold the rules every adapter shares, as
// Claude Code's provider tests hold its translation.
import { afterEach } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { Effect, Scope } from "effect"
import { type EntryRecord, openSqliteStorage } from "@sigma/kernel"
import { fromProviders } from "@sigma/models"
import {
  approveAutomatically,
  type Conversation,
  createRegistry,
  defineExtension,
  type Harness,
  type HarnessSettings,
  JOB_REPORT_KIND,
  openHarness,
  reportInput,
} from "@sigma/harness"
import {
  type Adapter,
  type Connection,
  type Frame,
  type Host,
  hostedRunTasks,
  Inbox,
  makeHostedProcesses,
  type Said,
  cannotMove,
} from "../../src/index.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** One scripted harness process: the test says its frames and reads what it was sent. */
export type Scripted = {
  readonly host: Host
  /**
   * Says frames, in order, as the harness would. The harness takes what it was sent before it says them, as Claude Code
   * replays a message it took.
   */
  readonly say: (...frames: Frame[]) => void
  /** Says frames before the harness took what it was sent: what it says of an earlier turn. */
  readonly sayBefore: (...frames: Frame[]) => void
  /** What the harness says when it is next interrupted, before it ends its turn: what it had begun by then. */
  readonly atInterrupt: Frame[]
  /** Everything the process was sent, in order. */
  readonly sent: Array<ReadonlyArray<Said>>
  /** Completes once the process was sent `count` messages. */
  readonly untilSent: (count: number) => Promise<void>
}

/** An adapter whose every process is scripted; `opened` lists them in the order they started. */
export const scriptedAdapter = () => {
  const opened: Scripted[] = []
  let first: (scripted: Scripted) => void = () => {}
  const firstOpened = new Promise<Scripted>((resolve) => (first = resolve))
  const adapter: Adapter<{}> = {
    kind: "scripted.run",
    name: "Scripted",
    api: "scripted",
    stopsOneJob: true,
    settings: (provider) => (provider === "scripted" ? {} : undefined),
    open: (_config, start, host) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const said = new Inbox<Frame>()
          const sent: Array<ReadonlyArray<Said>> = []
          /** How many of the messages sent the harness took. */
          let took = 0
          const sends: Array<{ readonly count: number; readonly resolve: () => void }> = []
          const scripted: Scripted = {
            host,
            say: (...frames) => {
              for (; took < sent.length; took++) said.push({ type: "took", id: String(took) })
              frames.forEach((frame) => said.push(frame))
            },
            sayBefore: (...frames) => frames.forEach((frame) => said.push(frame)),
            atInterrupt: [],
            sent,
            untilSent: (count) =>
              sent.length >= count ? Promise.resolve() : new Promise((resolve) => sends.push({ count, resolve })),
          }
          opened.push(scripted)
          first(scripted)
          const connection: Connection = {
            frames: said,
            session: start.session,
            holdsPosition: true,
            send: (message) => {
              sent.push(message)
              for (const waiting of sends.filter(({ count }) => sent.length >= count)) {
                sends.splice(sends.indexOf(waiting), 1)
                waiting.resolve()
              }
              return String(sent.length - 1)
            },
            canSelect: () => true,
            select: () => Effect.void,
            interrupt: async () => {
              for (const frame of scripted.atInterrupt.splice(0)) said.push(frame)
              said.push({ type: "idle" })
            },
            stopJob: async (job) => said.push({ type: "job-ended", id: job, status: "stopped" }),
            background: cannotMove("the scripted harness"),
            lastRequest: undefined,
          }
          return { connection, said }
        }),
        ({ said }) => Effect.sync(() => said.close()),
      ).pipe(Effect.map(({ connection }) => connection)),
  }
  return { adapter, opened, firstOpened }
}

/** A Harness running conversations on a scripted adapter, whose wakes submit reports as sigma's server does. */
export const open = (settings?: HarnessSettings) =>
  Effect.gen(function* () {
    const dir = mkdtempSync("/tmp/sigma-hosted-")
    dirs.push(dir)
    const scripted = scriptedAdapter()
    const registry = createRegistry()
    let harness: Harness | undefined
    const processes = yield* makeHostedProcesses({
      wake: (conversation, reports) =>
        Effect.flatMap(harness!.conversation(conversation), (handle) =>
          Effect.forEach(
            reports,
            (report) => (handle === undefined ? Effect.void : handle.submit(reportInput(report))),
            {
              discard: true,
            },
          ),
        ),
    })
    const tasks = hostedRunTasks({
      adapters: [scripted.adapter],
      processes,
      rootConversation: (conversation) => Effect.succeed(String(conversation)),
      remoteHands: {
        cwd: () => Effect.die("no target"),
        notice: () => Effect.succeed(undefined),
        retell: () => undefined,
      },
    })
    registry.install(defineExtension({ name: "scripted", tasks: tasks.tasks }))
    harness = yield* Effect.acquireRelease(
      Effect.flatMap(openSqliteStorage(join(dir, "kernel.sqlite")), (storage) =>
        openHarness(storage, {
          registry,
          models: fromProviders([]),
          runTasks: tasks.runTasks,
          ...(settings === undefined ? {} : { settings }),
          // Each run's end as an entry, where sigma's server records its own, so a transcript shows where runs end.
          runEnded: (tx, ended) =>
            Effect.asVoid(tx.appendEntry(ended.conversationId, { kind: RUN_END, data: { status: ended.end.status } })),
        }),
      ),
      (harness) => Effect.ignore(harness.close),
    )
    const conversation = yield* harness.createConversation({
      ownership: { kind: "ownerless" },
      agent: { model: { provider: "scripted", modelId: "" }, cwd: dir },
      init: (tx, created) => approveAutomatically(tx, created),
    })
    return { harness, conversation, opened: scripted.opened, firstOpened: scripted.firstOpened }
  })

export const RUN_END = "test.run_end"

export const entries = (conversation: Conversation) =>
  Effect.map(conversation.entries({ order: "ascending" }, 1000), (page) => page.items)

/** The transcript as lines: who said what, each report with its job, and each run's end. */
export const lines = (all: ReadonlyArray<EntryRecord>) =>
  all.flatMap((entry): string[] => {
    const message = entry.model?.[0] as any
    if (entry.kind === JOB_REPORT_KIND) {
      const job = (entry.data as { job?: string } | undefined)?.job
      return [`report${job === undefined ? "" : ` ${job}`}: ${message.content}`]
    }
    if (entry.kind === RUN_END) return ["run_end"]
    if (message?.role === "toolResult") return [`result: ${message.content.map((part: any) => part.text).join("")}`]
    if (message?.role === "user") return [`user: ${typeof message.content === "string" ? message.content : ""}`]
    if (message?.role === "assistant") {
      return message.content.map((part: any) =>
        part.type === "toolCall" ? `call ${part.name}` : `assistant: ${part.text}`,
      )
    }
    return []
  })

export const said = (text: string, response: string): Frame => ({
  type: "said",
  response,
  content: [{ type: "text", text }],
})
export const answered: Frame = { type: "answered", turnLimit: false }
export const idle: Frame = { type: "idle" }
export const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) => Effect.runPromise(Effect.scoped(effect))

export type Opened = { readonly opened: Scripted[]; readonly firstOpened: Promise<Scripted> }

/** A run on `prompt` that the harness answers with `frames`, as the process it got sends them. */
export const ask = (scripted: Opened, conversation: Conversation, prompt: string, ...frames: Frame[]) =>
  Effect.gen(function* () {
    const before = scripted.opened.at(-1)?.sent.length ?? 0
    yield* conversation.submit({ type: "input", content: prompt })
    const process = yield* Effect.promise(() => scripted.firstOpened)
    yield* Effect.promise(() => process.untilSent(before + 1))
    process.say(...frames)
    yield* conversation.waitForIdle
    return process
  })
