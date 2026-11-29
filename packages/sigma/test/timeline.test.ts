// The timeline: a real server in process, driven as a raw JSON-RPC client that draws rows instead of reading entries.
import { expect, setDefaultTimeout, test } from "bun:test"
import type { Timeline, TimelineRow } from "@sigma/protocol"
import { FakeAgy } from "./support/agy.ts"
import { FakeClaude } from "./support/claude.ts"
import { errorTag, RawClient, TEST_TIMEOUT } from "./support/raw.ts"
import {
  hold,
  person,
  runningServer,
  settled,
  start,
  submit,
  type TimelineWatch,
  watchTimeline,
  watchView,
} from "./support/server.ts"

setDefaultTimeout(TEST_TIMEOUT)

type AnyOp = readonly [string, ReadonlyArray<string | number>, ...unknown[]]
type Row<Tag extends TimelineRow["_tag"]> = Extract<TimelineRow, { _tag: Tag }>
const rowsOf = <Tag extends TimelineRow["_tag"]>(timeline: { readonly rows: ReadonlyArray<TimelineRow> }, tag: Tag) =>
  timeline.rows.filter((row): row is Row<Tag> => row._tag === tag)
const shape = (timeline: { readonly rows: ReadonlyArray<TimelineRow> }) => timeline.rows.map((row) => row._tag)

/** The run that answered with these words is over. */
const answered = (text: string) => (timeline: Timeline) =>
  timeline.state.status === "idle" &&
  rowsOf(timeline, "assistant").some((row) => row.text === text && row.streaming !== true)
const waiting = (timeline: Timeline) => timeline.state.status === "waiting"

const startWith = async (client: RawClient, cwd: string, options: Record<string, string>) =>
  (await client.call("conversation/start", { cwd, author: person("ada"), ...options })).result.conversation as string

/** The calls a work row stands for. */
const opened = async (client: RawClient, conversation: string, work: Row<"work">) => {
  const reply = await client.call("timeline/rows", { conversation, from: work.from, to: work.to, work: work.id })
  return reply.result.rows as ReadonlyArray<Row<"call">>
}

const CHECK = [{ text: "checking", tool: { name: "bash", input: { command: "echo approved" } } }, { text: "all done" }]
const CHECK_TWICE = [CHECK[0]!, { tool: { name: "bash", input: { command: "echo again" } } }, CHECK[1]!]

test("timeline-rows, timeline-fold: a run reads as the prompt, what the model said, one row for the calls it made in a row and the answer, to the client that watched it and to one that opens it later, and the work row's range answers its calls", async () => {
  await using server = await runningServer(CHECK_TWICE)
  const ada = await RawClient.connect(server.home.socket)
  const conversation = await startWith(ada, server.home.dir, { approvals: "auto" })
  const watched = watchTimeline(ada, conversation)
  await submit(ada, conversation, "check it")
  await watched.until(answered("all done"))
  const timeline = watched.timeline()
  expect(shape(timeline)).toEqual(["notice", "user", "assistant", "work", "assistant"])
  expect(timeline.rows[0]).toMatchObject({ event: "started", text: "ada started the conversation" })
  expect(timeline.rows[1]).toMatchObject({ text: "check it", author: person("ada") })
  expect(timeline.rows[2]).toMatchObject({ text: "checking" })
  expect(timeline.rows[3]).toMatchObject({ calls: { execute: 2 }, files: 0 })
  expect(timeline.state).toMatchObject({ status: "idle", cwd: server.home.dir, auto: true, approvals: [], inbox: [] })

  const grace = await RawClient.connect(server.home.socket)
  const later = watchTimeline(grace, conversation)
  await later.until(() => true)
  expect(later.timeline()).toEqual(timeline)

  expect(await opened(grace, conversation, rowsOf(timeline, "work")[0]!)).toMatchObject([
    {
      _tag: "call",
      kind: "execute",
      name: "bash",
      subject: "echo approved",
      status: "done",
      output: { text: expect.stringContaining("approved") },
    },
    { _tag: "call", subject: "echo again", status: "done" },
  ])
  ada.close()
  grace.close()
})

test("timeline-fold: a response that speaks between its calls keeps those words, and each work row beside them answers its own calls", async () => {
  const echo = (word: string) => ({ name: "bash", input: { command: "echo " + word } })
  await using server = await runningServer([
    { text: "checking", tool: echo("one") },
    { tool: echo("two"), between: "found it", tools: [echo("three")] },
    { tool: echo("four") },
    { text: "all done" },
  ])
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, { approvals: "auto" })
  const watched = watchTimeline(client, conversation)
  await submit(client, conversation, "check it")
  await watched.until(answered("all done"))
  const timeline = watched.timeline()
  expect(shape(timeline)).toEqual(["notice", "user", "assistant", "work", "assistant", "work", "assistant"])
  expect(rowsOf(timeline, "assistant")).toMatchObject([
    { text: "checking" },
    { text: "found it" },
    { text: "all done" },
  ])
  const [before, after] = rowsOf(timeline, "work")
  expect(await opened(client, conversation, before!)).toMatchObject([{ subject: "echo one" }, { subject: "echo two" }])
  expect(await opened(client, conversation, after!)).toMatchObject([
    { subject: "echo three" },
    { subject: "echo four" },
  ])
  client.close()
})

test("timeline-approval: a call that waits for a person reads as waiting, with the approval to answer it by, and then as what the person answered", async () => {
  await using server = await runningServer(CHECK)
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, {})
  const watched = watchTimeline(client, conversation)
  await submit(client, conversation, "check it")
  await watched.until(waiting)
  const [asking] = watched.timeline().state.approvals
  expect(asking).toMatchObject({ kind: "execute", name: "bash", subject: "echo approved" })
  expect(rowsOf(watched.timeline(), "call")).toMatchObject([
    { id: asking!.call, status: "waiting", approval: asking!.approval },
  ])
  const reply = await client.call("approval/resolve", {
    conversation,
    approval: asking!.approval,
    author: person("bo"),
    allow: false,
  })
  expect(reply.result).toEqual({ accepted: true })
  await watched.until(answered("all done"))
  expect(watched.timeline().state.approvals).toEqual([])
  expect(shape(watched.timeline())).toEqual(["notice", "user", "assistant", "call", "assistant"])
  expect(rowsOf(watched.timeline(), "call")).toMatchObject([
    { status: "denied", answer: { allow: false, author: person("bo") } },
  ])
  client.close()
})

test("timeline-append: an answer being written grows by the characters added, and its row keeps its place when the answer is committed", async () => {
  using held = hold()
  await using server = await runningServer([{ text: "one two three four five six seven eight", hold: held.path }])
  const client = await RawClient.connect(server.home.socket)
  const conversation = await start(client)
  const watched = watchTimeline(client, conversation)
  await submit(client, conversation, "count")
  await watched.until((timeline) => rowsOf(timeline, "assistant").some((row) => row.streaming === true))
  const place = watched.timeline().rows.findIndex((row) => row._tag === "assistant")
  const writing = watched.timeline().rows[place] as Row<"assistant">
  expect(writing.text.startsWith("one")).toBe(true)
  const before = watched.items.length
  held.release()
  await watched.until(answered("one two three four five six seven eight"))
  const committed = watched.timeline().rows[place] as Row<"assistant">
  expect(committed).toMatchObject({ _tag: "assistant", entry: expect.any(Number) })
  expect(committed.id).not.toBe(writing.id)
  const textOps = watched.items
    .slice(before)
    .flatMap((item) => (item._tag === "change" ? (item.ops as ReadonlyArray<AnyOp>) : []))
    .filter((op) => op[1].join(".") === ["rows", place, "text"].join("."))
  expect(textOps.length).toBeGreaterThan(0)
  expect(textOps.every((op) => op[0] === "a")).toBe(true)
  expect(textOps.map((op) => op[2]).join("")).toBe(committed.text.slice(writing.text.length))
  client.close()
})

test("timeline-page: a watch through a window names the entry before its rows, and the rows before them are read back a run at a time", async () => {
  await using server = await runningServer([{ text: "a" }, { text: "b" }, { text: "c" }])
  const client = await RawClient.connect(server.home.socket)
  const conversation = await start(client)
  const all = watchView(client, conversation)
  for (const [i, text] of ["one", "two", "three"].entries()) {
    await submit(client, conversation, text)
    await all.until(settled(i + 1))
  }
  const newest = watchTimeline(client, conversation, { min: 3, max: 6 })
  await newest.until(() => true)
  expect(newest.timeline().rows).toMatchObject([{ text: "three" }, { text: "c" }])

  const second = (await client.call("timeline/rows", { conversation, to: newest.timeline().before, limit: 1 })).result
  expect(second.rows).toMatchObject([{ text: "two" }, { text: "b" }])
  const first = (await client.call("timeline/rows", { conversation, to: second.before, limit: 1 })).result
  expect(first.rows).toMatchObject([{ event: "started" }, { text: "one" }, { text: "a" }])
  expect(first.before).toBeUndefined()

  const whole = (await client.call("timeline/rows", { conversation })).result
  expect(whole.rows).toEqual([...first.rows, ...second.rows, ...newest.timeline().rows])
  client.close()
})

test("timeline-page: rows read back to an entry between a call and its result say how the call went, and fold as the finished work they are", async () => {
  const echo = (word: string) => ({ tool: { name: "bash", input: { command: "echo " + word } } })
  await using server = await runningServer([echo("one"), echo("two"), { text: "all done" }])
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, { approvals: "auto" })
  const watched = watchTimeline(client, conversation)
  await submit(client, conversation, "check it")
  await watched.until(answered("all done"))
  const calls = await opened(client, conversation, rowsOf(watched.timeline(), "work")[0]!)
  expect(calls).toMatchObject([{ subject: "echo one" }, { subject: "echo two" }])

  const cut = (await client.call("timeline/rows", { conversation, to: calls[1]!.entry })).result
  expect(cut.rows.map((row: TimelineRow) => row._tag)).toEqual(["notice", "user", "work"])
  const work = cut.rows[2] as Row<"work">
  expect(work).toMatchObject({ calls: { execute: 2 } })
  expect(await opened(client, conversation, work)).toMatchObject([
    { subject: "echo one", status: "done", output: { text: "one" } },
    { subject: "echo two", status: "done", output: { text: "two" } },
  ])
  client.close()
})

test("timeline-thought: what Claude Code thinks is a row while it thinks, and stopping the run then leaves none of it in the transcript", async () => {
  using claude = new FakeClaude("read").holdBefore("thinking_tokens")
  await using server = await runningServer([], { claude: claude.options, claudeStop: "100 millis" })
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, { provider: "claude", approvals: "auto" })
  const view = watchView(client, conversation)
  const watched = watchTimeline(client, conversation)
  await submit(
    client,
    conversation,
    "Use the Read tool to read notes.txt, then reply with where the gnome lives, in three words.",
  )
  await watched.until((timeline) => rowsOf(timeline, "reasoning").some((row) => row.streaming === true))
  await client.call("conversation/interrupt", { author: person("ada"), conversation })
  await watched.until((timeline) => timeline.state.status === "idle")
  expect(rowsOf(watched.timeline(), "reasoning")).toEqual([])
  const thought = view
    .seen()
    .flatMap((entry) => (entry.model?.[0] as { content?: ReadonlyArray<{ type?: string }> } | undefined)?.content ?? [])
    .filter((block) => block.type === "thinking")
  expect(thought).toEqual([])
  client.close()
})

test("timeline-page: rows read back into a run that was stopped fold as finished work while the run that continues it works", async () => {
  using first = hold()
  using second = hold()
  await using server = await runningServer([
    { tool: { name: "bash", input: { command: "echo one" } } },
    { tool: { name: "bash", input: { command: "echo two" } } },
    { text: "half way there now", hold: first.path },
    { text: "continued and done", hold: second.path },
  ])
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, { approvals: "auto" })
  const watched = watchTimeline(client, conversation)
  const writing = (timeline: Timeline) => rowsOf(timeline, "assistant").some((row) => row.streaming === true)
  await submit(client, conversation, "check it")
  await watched.until(writing)
  await client.call("conversation/interrupt", { author: person("ada"), conversation })
  await watched.until((timeline) => timeline.state.status === "idle")
  const call = (await opened(client, conversation, rowsOf(watched.timeline(), "work")[0]!)).at(-1)!
  await client.call("conversation/continue", { author: person("ada"), conversation })
  await watched.until((timeline) => timeline.state.status === "working" && writing(timeline))
  const cut = (await client.call("timeline/rows", { conversation, to: call.entry })).result
  expect(cut.rows.map((row: TimelineRow) => row._tag)).toEqual(["notice", "user", "work"])
  second.release()
  await watched.until(answered("continued and done"))
  client.close()
})

test("timeline-thought: a server that restarts while Claude Code thinks shows none of that thought beside what Claude Code says next", async () => {
  using claude = new FakeClaude("read", "text").holdBefore("thinking_tokens")
  const first = await runningServer([], { claude: claude.options })
  const before = await RawClient.connect(first.home.socket)
  const conversation = await startWith(before, first.home.dir, { provider: "claude", approvals: "auto" })
  const thinking = watchTimeline(before, conversation)
  await submit(
    before,
    conversation,
    "Use the Read tool to read notes.txt, then reply with where the gnome lives, in three words.",
  )
  await thinking.until((timeline) => rowsOf(timeline, "reasoning").some((row) => row.streaming === true))
  before.close()
  await first.stop()

  await using server = await runningServer([], { home: first.home, claude: claude.options })
  const client = await RawClient.connect(server.home.socket)
  const watched = watchTimeline(client, conversation)
  const said = (timeline: Timeline) => rowsOf(timeline, "assistant").filter((row) => row.streaming !== true).length
  await watched.until(() => true)
  const already = said(watched.timeline())
  void claude.logged((fake) => fake.holding(1)).then(() => claude.release(1))
  let beside: ReadonlyArray<TimelineRow> | undefined
  await watched.until((timeline) => {
    if (said(timeline) > already) beside ??= rowsOf(timeline, "reasoning")
    return timeline.state.status === "idle"
  })
  expect(beside).toEqual([])
  client.close()
})

test("timeline-slow: a client that stops reading is not dropped, and when it reads again it is brought to now in a few changes", async () => {
  const prompts = 12
  await using server = await runningServer(Array.from({ length: prompts }, () => ({ text: "ok" })))
  const reader = await RawClient.connect(server.home.socket)
  const stalled = await RawClient.connect(server.home.socket, { ack: false })
  const conversation = await start(reader)
  const live = watchView(reader, conversation)
  const behind = watchTimeline(stalled, conversation)
  await Promise.all([live.until(() => true), behind.until(() => true)])
  await Promise.all(Array.from({ length: prompts }, (_, i) => submit(reader, conversation, "prompt " + String(i))))
  await live.until(settled(prompts))
  expect(behind.items).toHaveLength(1)
  stalled.resumeAcks(behind.id)
  const now = watchTimeline(reader, conversation)
  await now.until(() => true)
  await behind.until((timeline) => rowsOf(timeline, "assistant").length === prompts && timeline.state.status === "idle")
  expect(behind.timeline()).toEqual(now.timeline())
  expect(behind.items.length).toBeLessThanOrEqual(3)
  reader.close()
  stalled.close()
})

test("timeline-unknown: watching or reading the timeline of a conversation that does not exist says so, and a window that is not one is refused by name", async () => {
  await using server = await runningServer()
  const client = await RawClient.connect(server.home.socket)
  expect(errorTag(await client.watch("timeline/watch", { conversation: "nope" }).ended)).toBe("NoSuchConversation")
  expect(errorTag(await client.call("timeline/rows", { conversation: "nope" }))).toBe("NoSuchConversation")
  const conversation = await start(client)
  const refused = await client.watch("timeline/watch", { conversation, window: { min: 5, max: 2 } }).ended
  expect(errorTag(refused)).toBe("InvalidWindow")
  client.close()
})

const providerCall = async (watched: TimelineWatch, client: RawClient, conversation: string, answer: string) => {
  await watched.until(waiting)
  const [asking] = watched.timeline().state.approvals
  await client.call("approval/resolve", {
    conversation,
    approval: asking!.approval,
    author: person("ada"),
    allow: true,
  })
  await watched.until(answered(answer))
  return { asking, call: rowsOf(watched.timeline(), "call")[0] }
}

test("timeline-providers: a command Claude Code runs reads as the same kind of call as one sigma runs, named by its command", async () => {
  using claude = new FakeClaude("bash_allowed")
  await using server = await runningServer([], { claude: claude.options })
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, { provider: "claude", approvals: "ask" })
  const watched = watchTimeline(client, conversation)
  await submit(
    client,
    conversation,
    "Run the bash command `touch made.txt` with the Bash tool, then reply with exactly: made",
  )
  const { asking, call } = await providerCall(watched, client, conversation, "made")
  expect(asking).toMatchObject({ kind: "execute", name: "Bash", subject: "touch made.txt" })
  expect(call).toMatchObject({
    kind: "execute",
    name: "Bash",
    subject: "touch made.txt",
    status: "done",
    answer: { allow: true, author: person("ada") },
  })
  expect(shape(watched.timeline())).toEqual(["notice", "user", "call", "assistant"])
  client.close()
})

test("timeline-providers: a command Gemini runs through agy reads as the same kind of call, named by its command", async () => {
  using agy = new FakeAgy("approval_allowed")
  await using server = await runningServer([], { agy: agy.options })
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, {
    provider: "agy",
    model: "gemini-4-hydrogen",
    effort: "low",
    approvals: "ask",
  })
  const watched = watchTimeline(client, conversation)
  await submit(client, conversation, "Run the shell command `touch allowed.txt`, then reply with exactly: touched")
  const { asking, call } = await providerCall(watched, client, conversation, "touched")
  expect(asking).toMatchObject({ kind: "execute", name: "run_command", subject: "touch allowed.txt" })
  expect(call).toMatchObject({ kind: "execute", name: "run_command", subject: "touch allowed.txt", status: "done" })
  client.close()
})
