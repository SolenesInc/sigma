// The timeline: a real server in process, driven as a raw JSON-RPC client that draws rows instead of reading entries.
import { expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ScriptStep } from "@sigma/models"
import { applyImmutable, type Op } from "@sigma/delta"
import type { Timeline, TimelineRow, View } from "@sigma/protocol"
import { FakeAgy } from "./support/agy.ts"
import { FakeClaude } from "./support/claude.ts"
import { answered, type Conversation, testClient, type TestClient } from "./support/client.ts"
import { FakeOpenAi, signIn } from "./support/openai.ts"
import { png } from "./support/png.ts"
import { errorTag, RawClient, TEST_TIMEOUT } from "./support/raw.ts"
import { TestTargets } from "./support/targets.ts"
import { JOB_STOP_AGENT_PROMPT, JOB_STOP_PROMPT } from "./support/journeys.ts"
import {
  hold,
  person,
  runningServer,
  settled,
  start,
  submit,
  type TimelineWatch,
  type ViewWatch,
  watchTimeline,
  watchView,
} from "./support/server.ts"

setDefaultTimeout(TEST_TIMEOUT)

type AnyOp = readonly [string, ReadonlyArray<string | number>, ...unknown[]]
type Row<Tag extends TimelineRow["_tag"]> = Extract<TimelineRow, { _tag: Tag }>
const rowsOf = <Tag extends TimelineRow["_tag"]>(timeline: { readonly rows: ReadonlyArray<TimelineRow> }, tag: Tag) =>
  timeline.rows.filter((row): row is Row<Tag> => row._tag === tag)
const shape = (timeline: { readonly rows: ReadonlyArray<TimelineRow> }) => timeline.rows.map((row) => row._tag)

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

test("interrupt-withdraw: the interrupted row names the stop's requestId and the prompts it withdrew, so a client that lost the answer still gives them back", async () => {
  using held = hold()
  await using server = await runningServer([{ text: "one two three four five six seven eight", hold: held.path }])
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, { approvals: "auto" })
  const watched = watchTimeline(client, conversation)
  await submit(client, conversation, "count")
  await watched.until((timeline) => rowsOf(timeline, "assistant").some((row) => row.streaming === true))
  await submit(client, conversation, "then this", "waiting-1")
  await submit(client, conversation, "and this", "waiting-2", person("bo"), true)
  await client.call("conversation/interrupt", { author: person("ada"), conversation, requestId: "stop-1" })
  await watched.until((timeline) => timeline.state.status === "idle")

  const later = await RawClient.connect(server.home.socket)
  const reopened = watchTimeline(later, conversation)
  await reopened.until(() => true)
  const timeline = reopened.timeline()
  expect(rowsOf(timeline, "notice").filter((row) => row.event === "interrupted")).toMatchObject([
    {
      author: person("ada"),
      text: "ada interrupted",
      requestId: "stop-1",
      withdrawn: [
        { requestId: "waiting-1", author: person("ada"), text: "then this" },
        { requestId: "waiting-2", author: person("bo"), text: "and this" },
      ],
    },
  ])
  expect(rowsOf(timeline, "user").map((row) => row.text)).toEqual(["count"])
  client.close()
  later.close()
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

test("signin-signed-out-end: a run whose provider is signed out ends on a row naming the reason and the provider to sign in to", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using server = await runningServer([], { agy: agy.options })
  const client = await RawClient.connect(server.home.socket)
  const conversation = await startWith(client, server.home.dir, {
    provider: "agy",
    model: "gemini-4-hydrogen",
    effort: "low",
  })
  const watched = watchTimeline(client, conversation)
  await submit(client, conversation, "Reply with exactly: hello")
  await watched.until((timeline) => rowsOf(timeline, "end").length === 1 && timeline.state.status === "idle")
  expect(rowsOf(watched.timeline(), "end")).toEqual([
    {
      _tag: "end",
      id: expect.any(String),
      entry: expect.any(Number),
      outcome: "failed",
      message: "agy is not signed in; sign in to agy again",
      reason: "signed_out",
      provider: "agy",
    },
  ])
  client.close()
})

// What a client shows, read through the test client as a person at one would act, as the timeline's rows and state.

const call = (name: string, input: Record<string, unknown>, agent?: string): ScriptStep => ({
  tool: { name, input },
  ...(agent === undefined ? {} : { agent }),
})

test("target-reaching: while a target's connector holds its hello, a client reads the conversation reaching the target, and the state goes at the hello", async () => {
  using targets = new TestTargets()
  const work = targets.add("box", "box-1")
  // The call holds the target's next connects and stops its sigma-env, so the next request waits to reach it again.
  const holdNext = `touch ${join(targets.root, "box", "hold")}; ${targets.killCommand("box")}`
  await using server = await runningServer([call("bash", { command: holdNext }), { text: "reached again" }], {
    config: { target_connector: targets.connector },
  })
  await using ada = await testClient(server.home)
  const talk = await ada.start({ target: "box", cwd: work, approvals: "auto" })
  await talk.say("go")
  const reaching = await talk.until((timeline) => timeline.state.reaching !== undefined, "reaching the target")
  expect(reaching.state).toMatchObject({ status: "working", reaching: { target: "box" } })
  targets.release("box")
  await talk.until(answered("reached again"))
  expect(talk.timeline().state.reaching).toBeUndefined()
})

test("queue-show, steer-show: a steer and a follow-up sent while sigma works wait where another client reads them, by who sent them, until each runs", async () => {
  using held = hold()
  await using server = await runningServer([
    { text: "slow one two three", hold: held.path },
    { text: "turning left now" },
  ])
  await using ada = await testClient(server.home)
  await using bo = await testClient(server.home, person("bo"))
  const talk = await ada.start()
  await talk.say("first")
  await talk.until((timeline) => timeline.state.status === "working")
  await talk.say("turn left", { steer: true })
  await talk.say("second")
  const seen = bo.open(talk.id)
  await seen.until((timeline) => timeline.state.inbox.length === 2, "both waiting")
  expect(seen.timeline().state.inbox).toMatchObject([
    { author: ada.author, text: "turn left", steer: true },
    { author: ada.author, text: "second", steer: false },
  ])
  held.release()
  const ran = await seen.until(
    (timeline) => timeline.state.status === "idle" && timeline.state.inbox.length === 0,
    "both ran",
  )
  expect(rowsOf(ran, "user").map((row) => row.text)).toEqual(["first", "turn left", "second"])
  // The steer reached the run before its answer.
  const place = (text: string) => ran.rows.findIndex((row) => "text" in row && row.text === text)
  expect(place("turn left")).toBeLessThan(place("turning left now"))
})

test("model-status: a client reads the conversation's model from its start, and the model a person switched it to", async () => {
  await using server = await runningServer()
  await using ada = await testClient(server.home)
  const talk = await ada.start()
  expect((await talk.until(() => true)).state.model).toMatchObject({ provider: "script", model: "script" })
  const selection = { provider: "script", model: "script-code-mode", effort: "low" }
  await talk.call("conversation/select_model", { selection })
  const switched = await talk.until((timeline) => timeline.state.model.model === "script-code-mode")
  expect(switched.state.model).toEqual(selection)
  expect(rowsOf(switched, "notice").filter((row) => row.event === "model")).toMatchObject([
    { author: ada.author, text: "ada switched to script · script-code-mode · low" },
  ])
})

test("usage-context-live: a client reads the tokens a conversation spent and how full its context is, as each run ends", async () => {
  await using server = await runningServer([
    { text: "answer one", usage: { input: 1200, output: 300 } },
    { text: "answer two", usage: { input: 2000, output: 500, cacheRead: 1000, cacheWrite: 200 } },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start()
  await talk.say("one")
  expect((await talk.until(answered("answer one"))).state).toMatchObject({ tokens: 1500, context: 1500 })
  await talk.say("two")
  expect((await talk.until(answered("answer two"))).state).toMatchObject({ tokens: 5200, context: 3700 })
})

test("run-retry-live: while a provider fails, a client reads the error and when the run asks again, and an interrupt ends it", async () => {
  // Failing on every try, so the run is still retrying however late the interrupt comes: a first try and three retries.
  await using server = await runningServer(Array.from({ length: 4 }, () => ({ fail: "503 service unavailable" })))
  await using ada = await testClient(server.home)
  const talk = await ada.start()
  await talk.say("hi")
  const retrying = await talk.until((timeline) => timeline.state.retry !== undefined, "a retry")
  expect(retrying.state.retry!.error).toContain("503")
  // When the retry comes, after the run began: not the wall clock, which a slow reader would pass.
  expect(retrying.state.retry!.at).toBeGreaterThan(retrying.state.since!)
  await talk.interrupt()
  const stopped = await talk.until((timeline) => timeline.state.status === "idle")
  expect(stopped.state.retry).toBeUndefined()
  expect(rowsOf(stopped, "end")).toMatchObject([{ outcome: "interrupted" }])
  expect(rowsOf(stopped, "assistant")).toEqual([])
})

test("compaction-live-status, compact-rpc: a client reads a compaction running until its summary is placed, and why a later one failed", async () => {
  // Past the 20,000 tokens a summary keeps by default, so the run before it is summarized.
  const long = "word ".repeat(20_000)
  using held = hold()
  await using server = await runningServer([
    { text: "a" },
    { text: "b" },
    { text: "summary of one", hold: held.path },
    { text: "c" },
    { fail: "the summary model is gone" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start()
  for (const answer of ["a", "b"]) {
    await talk.say(long)
    await talk.until(answered(answer))
  }
  const compacting = talk.call("conversation/compact")
  await talk.until((timeline) => timeline.state.compacting === true, "compacting")
  held.release()
  expect(await compacting).toEqual({ outcome: "compacted" })
  const compacted = await talk.until((timeline) => timeline.state.compacting === undefined)
  expect(rowsOf(compacted, "notice").filter((row) => row.event === "compacted")).toMatchObject([
    { author: ada.author, text: "ada compacted the context" },
  ])
  expect(compacted.state).not.toHaveProperty("compactionFailed")

  await talk.say(long)
  await talk.until(answered("c"))
  expect(await talk.call("conversation/compact")).toMatchObject({ outcome: "failed" })
  // Named once, for every client: not "Summarization failed: ...".
  const failed = await talk.until((timeline) => timeline.state.compactionFailed !== undefined, "why it failed")
  expect(failed.state.compactionFailed).toBe("the summary model is gone")
})

interface NoticeCase {
  /** The test's title: the use cases it covers, then what a person would see broken. */
  readonly title: string
  /** The script, given the targets and a `hold` path nothing releases. */
  readonly script: (targets: TestTargets, held: string) => ReadonlyArray<ScriptStep>
  readonly start?: Record<string, unknown>
  /** What a person does. It answers the conversation that shows the notice, when that is not `talk`. */
  readonly act: (talk: Conversation, client: TestClient) => Promise<Conversation | void>
  readonly notice: Partial<Row<"notice">>
  /** What else that conversation's timeline holds once the notice is there. */
  readonly then?: (timeline: Timeline) => void
}

/** A bash call that gives the target new instance and files ids, then stops its sigma-env, as a restart would. */
const changeTo = (targets: TestTargets, instance: string, files: string) =>
  call("bash", { command: `echo ${instance} > ../instance; echo ${files} > ../files; ${targets.killCommand("box")}` })

const NOTICES: ReadonlyArray<NoticeCase> = [
  {
    title: "fork-shown: a fork's timeline says who forked it, and holds only what came before",
    script: () => [{ text: "answer one" }, { text: "answer two" }],
    act: async (talk, client) => {
      await talk.say("prompt one")
      const first = await talk.until(answered("answer one"))
      await talk.say("prompt two")
      await talk.until(answered("answer two"))
      const at = rowsOf(first, "assistant").find((row) => row.text === "answer one")!.entry!
      return client.open((await talk.call("conversation/fork", { at })).conversation)
    },
    notice: { event: "forked", author: person("ada"), text: "ada forked the conversation here" },
    then: (timeline) => expect(rowsOf(timeline, "assistant").map((row) => row.text)).toEqual(["answer one"]),
  },
  {
    title:
      "interrupt-wire: an interrupted answer reads as who interrupted it, and its run's end says it was interrupted",
    script: (_, held) => [{ text: "one two three four five six seven eight nine ten", hold: held }],
    act: async (talk) => {
      await talk.say("count")
      await talk.until((timeline) => rowsOf(timeline, "assistant").some((row) => row.streaming === true))
      await talk.interrupt()
    },
    notice: { event: "interrupted", author: person("ada"), text: "ada interrupted" },
    then: (timeline) => expect(rowsOf(timeline, "end")).toMatchObject([{ outcome: "interrupted" }]),
  },
  {
    title: "continue-rpc: a failed run reads as why it failed, and going on with no new input as who continued it",
    script: () => [{ fail: "provider went away" }, { text: "back on it" }],
    act: async (talk) => {
      await talk.say("hi")
      await talk.until((timeline) => rowsOf(timeline, "end").length === 1 && timeline.state.status === "idle")
      await talk.call("conversation/continue")
      await talk.until(answered("back on it"))
    },
    notice: { event: "continued", author: person("ada"), text: "ada continued" },
    then: (timeline) =>
      expect(rowsOf(timeline, "end")).toMatchObject([{ outcome: "failed", message: "provider went away" }]),
  },
  {
    title: "withdraw-rpc: a submission taken back from the inbox reads as who withdrew it, and never runs",
    script: () => [call("bash", { command: "echo hi" }), { text: "all done" }],
    start: { approvals: "ask" },
    act: async (talk) => {
      await talk.say("first")
      const approval = await talk.approval()
      await talk.say("second")
      const [waiting] = (await talk.until((timeline) => timeline.state.inbox.length === 1)).state.inbox
      expect(await talk.call("submission/withdraw", { submission: waiting!.submission })).toEqual({
        result: "withdrawn",
      })
      await talk.allow(approval)
      await talk.until(answered("all done"))
    },
    notice: { event: "withdrew", author: person("ada"), text: "ada withdrew a waiting input" },
    then: (timeline) => expect(rowsOf(timeline, "user").map((row) => row.text)).toEqual(["first"]),
  },
  {
    title: "reset-handoff: a reset reads as who started a new context, with its handoff",
    script: () => [{ text: "answer one" }],
    act: async (talk) => {
      await talk.say("prompt one")
      await talk.until(answered("answer one"))
      await talk.call("conversation/reset", { handoff: "we were counting sheep" })
    },
    notice: {
      event: "reset",
      author: person("ada"),
      text: "ada started a new context",
      detail: "we were counting sheep",
    },
  },
  {
    title: "configure-rpc, run-turn-limit: a turn limit reads as who set it, and a looping run's end names it",
    script: () => [call("bash", { command: "echo again" }), call("bash", { command: "echo again" })],
    act: async (talk) => {
      await talk.call("conversation/configure", { maxTurns: 1 })
      await talk.say("loop")
      await talk.until((timeline) => rowsOf(timeline, "end").length === 1 && timeline.state.status === "idle")
    },
    notice: { event: "configured", author: person("ada"), text: "ada set the turn limit to 1 turn" },
    then: (timeline) =>
      expect(rowsOf(timeline, "end")).toMatchObject([
        { outcome: "failed", message: "reached the turn limit of 1 turn" },
      ]),
  },
  {
    title: "target-restarted: a client reads that the computer behind the target restarted with its files kept",
    script: (targets) => [changeTo(targets, "box-2", "vol-1"), { text: "noted" }],
    start: { target: "box" },
    act: async (talk) => {
      await talk.say("go")
      await talk.until(answered("noted"))
    },
    notice: { event: "target_changed", text: "box restarted as box-2: files kept, processes gone" },
  },
  {
    title: "target-replaced: a client reads that the computer behind the target was replaced, and what is gone",
    script: (targets) => [changeTo(targets, "box-3", "vol-3"), { text: "noted" }],
    start: { target: "box" },
    act: async (talk) => {
      await talk.say("go")
      await talk.until(answered("noted"))
    },
    notice: {
      event: "target_changed",
      text: "box was replaced by box-3: files, processes and changes from before are gone",
    },
  },
  {
    title: "mcp-unlisted: a client reads why an MCP server the conversation names offers it no tools",
    script: () => [],
    start: { mcpServers: [{ name: "ghost", description: "Never registered" }] },
    act: async () => {},
    notice: {
      event: "mcp_unlisted",
      text: "the MCP server ghost offers this conversation no tools: no client connected to sigma registers it",
    },
  },
]

for (const each of NOTICES)
  test(each.title, async () => {
    using targets = new TestTargets()
    using held = hold()
    const work = targets.add("box", "box-1", "vol-1")
    await using server = await runningServer(each.script(targets, held.path), {
      config: { target_connector: targets.connector },
    })
    await using ada = await testClient(server.home)
    const options: Record<string, unknown> = { approvals: "auto", ...each.start }
    const talk = await ada.start(options["target"] === undefined ? options : { cwd: work, ...options })
    const shown = (await each.act(talk, ada)) ?? talk
    const timeline = await shown.until(
      (timeline) => rowsOf(timeline, "notice").some((row) => row.event === each.notice.event),
      "the " + each.notice.event + " notice",
    )
    expect(rowsOf(timeline, "notice").filter((row) => row.event === each.notice.event)).toMatchObject([each.notice])
    each.then?.(timeline)
  })

test("worker-card: a worker reads as an agent call on its parent, a person answers the call it asks about in the worker's own timeline, and the parent's answer follows", async () => {
  await using server = await runningServer([
    call("start_worker", { task_name: "scribe", message: "write it down", fork_turns: "none" }),
    call("wait_worker", { timeout_ms: 600_000 }),
    { text: "the scribe is done" },
    call("bash", { command: "echo scribbled" }, "/root/scribe"),
    { agent: "/root/scribe", text: "wrote it" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "ask" })
  await talk.say("delegate")
  const started = await talk.until(
    (timeline) => rowsOf(timeline, "call").some((row) => row.agent !== undefined),
    "the worker's call",
  )
  const card = rowsOf(started, "call").find((row) => row.agent !== undefined)!
  expect(card).toMatchObject({ kind: "agent", name: "start_worker", subject: "scribe", agent: { title: "scribe" } })
  // The call answered when the worker started, so the row does not say how the worker stands: its own timeline does.
  expect(card.agent).not.toHaveProperty("state")
  const scribe = ada.open(card.agent!.conversation)
  const approval = await scribe.approval()
  expect(approval).toMatchObject({ kind: "execute", name: "bash", subject: "echo scribbled" })
  await scribe.allow(approval)
  await talk.until(answered("the scribe is done"))
  expect(await scribe.calls()).toMatchObject([
    { name: "bash", status: "done", answer: { allow: true, author: ada.author } },
  ])
  const [worker, waited] = await talk.calls()
  expect(worker).toMatchObject({ kind: "agent", status: "done" })
  expect(worker!.agent).not.toHaveProperty("state")
  expect(worker).not.toHaveProperty("output")
  expect(waited).toMatchObject({
    name: "wait_worker",
    status: "done",
    received: [{ from: "/root/scribe", text: "wrote it", final: true }],
  })
  expect(waited).not.toHaveProperty("output")
})

/** A worker's start_worker or assign_worker call, by the worker it names. */
const workerCall = (calls: ReadonlyArray<Row<"call">>, tool: string, worker: string) =>
  calls.find((row) => row.name === tool && row.subject === worker)!

test("worker-job, job-stop, background-count: a worker with an assignment in flight is listed as a job of its parent, job/stop stops one as stop_worker does, naming who interrupted it and the prompt it withdrew in the worker's own conversation and telling its parent nothing, while the other works on and is listed no more once it answered", async () => {
  using stuck = hold()
  using slow = hold()
  await using server = await runningServer([
    {
      tools: [
        { name: "start_worker", input: { task_name: "first", message: "write it down", fork_turns: "none" } },
        { name: "start_worker", input: { task_name: "second", message: "write it down too", fork_turns: "none" } },
      ],
    },
    { text: "started both" },
    { agent: "/root/first", text: "writing it", hold: stuck.path },
    { agent: "/root/second", text: "wrote it too", hold: slow.path },
    { text: "the second is done" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  await talk.say("delegate")
  const started = await talk.until(answered("started both"), "the run that started both workers")
  const calls = await talk.calls()
  // The two calls run side by side, so either worker may be listed first.
  expect([...started.state.jobs].sort((left, right) => left.id.localeCompare(right.id))).toEqual(
    ["first", "second"].map((name) => ({
      id: "/root/" + name,
      by: "sigma",
      kind: "agent",
      title: name,
      call: workerCall(calls, "start_worker", name).id,
      conversation: workerCall(calls, "start_worker", name).agent!.conversation,
    })),
  )

  // A prompt a person sent the worker waits behind its run, and the stop withdraws it.
  const first = ada.open(workerCall(calls, "start_worker", "first").agent!.conversation)
  await first.say("and sign it")
  await first.until((timeline) => timeline.state.inbox.length === 1, "the prompt waiting in the worker's inbox")
  await talk.call("job/stop", { job: "/root/first" })
  const stopped = await talk.until((timeline) => timeline.state.jobs.length === 1, "the first worker stopped")
  expect(stopped.state.jobs).toMatchObject([{ id: "/root/second" }])
  const interrupted = await first.until(
    (timeline) => timeline.state.status === "idle" && rowsOf(timeline, "end").length === 1,
    "the first worker's run ended",
  )
  expect(rowsOf(interrupted, "end")).toMatchObject([{ outcome: "interrupted" }])
  expect(rowsOf(interrupted, "notice").filter((row) => row.event === "interrupted")).toMatchObject([
    { text: "ada interrupted", author: ada.author, withdrawn: [{ author: ada.author, text: "and sign it" }] },
  ])
  expect(interrupted.state.inbox).toEqual([])
  // The worker has no assignment in flight now, so its parent has no such job.
  await expect(talk.call("job/stop", { job: "/root/first" })).rejects.toThrow(
    `conversation ${talk.id} has no job /root/first`,
  )

  slow.release()
  const done = await talk.until(answered("the second is done"), "the run the second worker's answer started")
  expect(done.state.jobs).toEqual([])
  // A stopped worker mails nothing, as when stop_worker stops it: only the second's answer reached the parent.
  expect(rowsOf(done, "inbound")).toMatchObject([{ source: "worker", name: "/root/second", text: "wrote it too" }])
})

test("worker-job, worker-assign: a worker given a second assignment while it answers its first is listed under the newer call, and stays listed until it answered both", async () => {
  using first = hold()
  using second = hold()
  await using server = await runningServer([
    call("start_worker", { task_name: "scribe", message: "note one thing", fork_turns: "none" }),
    { text: "started it" },
    call("assign_worker", { target: "scribe", message: "note another" }),
    { text: "asked again" },
    { agent: "/root/scribe", text: "first note", hold: first.path },
    { agent: "/root/scribe", text: "second note", hold: second.path },
    { text: "got the first" },
    { text: "got the second" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  await talk.say("take a note")
  const started = await talk.until(answered("started it"), "the run that started the worker")
  const job = (calls: ReadonlyArray<Row<"call">>, tool: string) => ({
    id: "/root/scribe",
    by: "sigma",
    kind: "agent" as const,
    title: "scribe",
    call: workerCall(calls, tool, "scribe").id,
    conversation: workerCall(calls, "start_worker", "scribe").agent!.conversation,
  })
  expect(started.state.jobs).toEqual([job(await talk.calls(), "start_worker")])
  // The second assignment arrives while the worker writes its first answer, so it starts a run of its own after it.
  const scribe = ada.open(started.state.jobs[0]!.conversation!)
  await scribe.until(
    (timeline) => rowsOf(timeline, "assistant").some((row) => row.streaming === true),
    "the worker writing its first answer",
  )
  await talk.say("and another")
  const asked = await talk.until(answered("asked again"), "the run that gave the second assignment")
  const listed = [job(await talk.calls(), "assign_worker")]
  expect(asked.state.jobs).toEqual(listed)

  first.release()
  const between = await talk.until(answered("got the first"), "the run the first note started")
  expect(between.state.jobs).toEqual(listed)
  second.release()
  const done = await talk.until(answered("got the second"), "the run the second note started")
  expect(done.state.jobs).toEqual([])
})

test("job-stop, background-count: stopping one of two Claude background commands while the conversation is idle stops it through Claude Code, and the timeline shows it stopped with its report and no run, while the other keeps working", async () => {
  using claude = new FakeClaude("job_stop")
  await using server = await runningServer([], { claude: claude.options })
  await using ada = await testClient(server.home)
  const talk = await ada.start({ provider: "claude", approvals: "auto" })
  await talk.say(JOB_STOP_PROMPT)
  const started = await talk.until(
    (timeline) => timeline.state.status === "idle" && timeline.state.jobs.length === 2,
    "both jobs",
  )
  expect(started.state.jobs).toMatchObject([
    { by: "Claude Code", kind: "command", title: "First sleep" },
    { by: "Claude Code", kind: "command", title: "Second sleep" },
  ])
  const [first, second] = started.state.jobs
  await expect(talk.call("job/stop", { job: "b0000000f" })).rejects.toThrow(
    `conversation ${talk.id} has no job b0000000f`,
  )

  await talk.call("job/stop", { job: first!.id })
  const stopped = await talk.until((timeline) => rowsOf(timeline, "inbound").length === 1, "the stopped job's report")
  expect(stopped.state.jobs).toMatchObject([{ id: second!.id, title: "Second sleep" }])
  expect(rowsOf(stopped, "inbound")).toMatchObject([
    {
      source: "job",
      name: "First sleep",
      status: "stopped",
      text: 'The background command "First sleep" was stopped by ada.',
    },
  ])
  expect(stopped.state.status).toBe("idle")
  expect(await talk.calls()).toMatchObject([
    { name: "Bash", background: "stopped" },
    { name: "Bash", background: "working" },
  ])
  await claude.logged((fake) => stopTasks(fake).length === 1)
  expect(stopTasks(claude)).toEqual([
    expect.objectContaining({
      received: expect.objectContaining({ request: { subtype: "stop_task", task_id: first!.id } }),
    }),
  ])
  await expect(talk.call("job/stop", { job: first!.id })).rejects.toThrow(`job ${first!.id} already ended: stopped`)

  // The stop started no run: the next one is the person's. While it works, the person stops the second job: its report
  // joins that run, and Claude Code's own word of either stop is not told again.
  await talk.say("Reply with exactly: done")
  await talk.until((timeline) => timeline.state.status === "working", "the next run")
  await talk.call("job/stop", { job: second!.id })
  const done = await talk.until(answered("done"), "the next run's answer")
  const kinds = (
    (await talk.call("conversation/entries", { order: "ascending", limit: 100 })).entries as ReadonlyArray<{
      kind: string
    }>
  ).map((entry) => entry.kind)
  expect(kinds.filter((kind) => kind === "run_end")).toHaveLength(2)
  expect(done.state.jobs).toEqual([])
  expect(rowsOf(done, "inbound")).toMatchObject([
    { name: "First sleep", status: "stopped" },
    { name: "Second sleep", status: "stopped", text: 'The background command "Second sleep" was stopped by ada.' },
  ])
  expect(stopTasks(claude)).toHaveLength(2)
})

test("job-stop, claude-job-report: stopping one background Claude subagent with job/stop and another by interrupting its own conversation stops each through Claude Code, and the parent shows each stopped once, naming who stopped it", async () => {
  using claude = new FakeClaude("job_stop_agent")
  await using server = await runningServer([], { claude: claude.options })
  await using ada = await testClient(server.home)
  const talk = await ada.start({ provider: "claude", approvals: "auto" })
  await talk.say(JOB_STOP_AGENT_PROMPT)
  const started = await talk.until((timeline) => timeline.state.jobs.length === 2, "both subagents")
  expect(started.state.jobs).toMatchObject([
    { by: "Claude Code", kind: "agent", title: "First helper" },
    { by: "Claude Code", kind: "agent", title: "Second helper" },
  ])
  const [first, second] = started.state.jobs

  await talk.call("job/stop", { job: first!.id })
  await talk.until((timeline) => timeline.state.jobs.length === 1, "the first subagent stopped")
  await talk.call("conversation/interrupt", { conversation: second!.conversation })
  const done = await talk.until(answered("Both helpers stopped."), "the parent's answer")
  expect(done.state.jobs).toEqual([])
  expect(rowsOf(done, "inbound")).toEqual([
    expect.objectContaining({
      name: "First helper",
      status: "stopped",
      text: 'The background agent "First helper" was stopped by ada.',
    }),
    expect.objectContaining({
      name: "Second helper",
      status: "stopped",
      text: 'The background agent "Second helper" was stopped by ada.',
    }),
  ])
  expect(stopTasks(claude).map((entry) => entry.received.request.task_id)).toEqual([first!.id, second!.id])
})

const stopTasks = (claude: FakeClaude) =>
  claude.log().filter((entry) => entry.received?.request?.subtype === "stop_task")

/** A shell line that waits until a file named `name` exists in the command's folder. */
const waitFor = (name: string) => `while [ ! -e ${name} ]; do sleep 0.01; done`
/** The file a background command's report names as holding its whole output. */
const fullOutput = (text: string) => /Full output: (\S+)/.exec(text)?.[1]

const BACKGROUND_ECHO = `echo started; ${waitFor("go")}; echo finished`

test("job-command, background-count: a command started in the background answers at once and is listed as a job while it works, and its report starts a run once it ends", async () => {
  await using server = await runningServer([
    { tool: { name: "bash", input: { command: BACKGROUND_ECHO, background: true } } },
    { text: "started it" },
    { text: "it finished" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  await talk.say("run it in the background")
  const started = await talk.until(answered("started it"), "the run that started the job")
  expect(started.state.jobs).toMatchObject([{ id: "1", kind: "command", title: BACKGROUND_ECHO }])
  const [call] = await talk.calls()
  expect(call).toMatchObject({ name: "bash", status: "done", background: "working" })
  expect(JSON.stringify(call!.output)).toContain("Started in the background as job 1.")

  writeFileSync(join(server.home.dir, "go"), "")
  const done = await talk.until(answered("it finished"), "the run the job's report started")
  expect(done.state.jobs).toEqual([])
  expect(await talk.calls()).toMatchObject([{ name: "bash", background: "done" }])
  const reports = rowsOf(done, "inbound")
  expect(reports).toMatchObject([{ source: "job", name: BACKGROUND_ECHO, status: "done" }])
  expect(reports[0]!.text).toStartWith(`The background command "${BACKGROUND_ECHO}" completed.\nstarted\nfinished\n`)
  expect(readFileSync(fullOutput(reports[0]!.text)!, "utf8")).toBe("started\nfinished\n")
  const report = done.rows.indexOf(reports[0]!)
  const answer = done.rows.findIndex((row) => row._tag === "assistant" && row.text === "it finished")
  expect(report).toBeLessThan(answer)
})

test("job-command, interrupt-idle: stop_job stops a command started in the background, as interrupting the idle conversation does; its report joins the conversation and starts no run", async () => {
  await using server = await runningServer([
    { tool: { name: "bash", input: { command: waitFor("never"), background: true } } },
    { tool: { name: "stop_job", input: { job: "1" } } },
    { tool: { name: "stop_job", input: { job: "1" } } },
    { text: "stopped it" },
    { tool: { name: "bash", input: { command: waitFor("never-again"), background: true } } },
    { text: "started another" },
    { text: "nothing else" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  await talk.say("start it, then stop it")
  const stopped = await talk.until(answered("stopped it"), "the run that stopped the job")
  expect(stopped.state.jobs).toEqual([])
  const calls = await talk.calls()
  expect(calls).toMatchObject([
    { name: "bash", background: "stopped" },
    { name: "stop_job", status: "done" },
    { name: "stop_job", status: "failed" },
  ])
  expect(JSON.stringify(calls[1]!.output)).toContain("Stopped job 1.")
  expect(JSON.stringify(calls[2]!.output)).toContain("job 1 already ended: stopped")
  expect(rowsOf(stopped, "inbound")).toMatchObject([{ source: "job", status: "stopped" }])
  expect(rowsOf(stopped, "inbound")[0]!.text).toStartWith(
    `The background command "${waitFor("never")}" was stopped.\nFull output: `,
  )

  // Stopped while the conversation is idle, a job's report starts no run: the next input gets the next answer.
  await talk.say("start another")
  await talk.until(
    (timeline) => answered("started another")(timeline) && timeline.state.jobs.length === 1,
    "the second job",
  )
  await talk.interrupt()
  await talk.until((timeline) => rowsOf(timeline, "inbound").length === 2, "the second job's report")
  await talk.say("anything else?")
  const done = await talk.until(answered("nothing else"), "the answer to the next input")
  expect(rowsOf(done, "inbound")).toMatchObject([{ status: "stopped" }, { status: "stopped" }])
  expect(rowsOf(done, "assistant").map((row) => row.text)).toEqual(["stopped it", "started another", "nothing else"])
})

test("job-command, job-stop: job/stop stops one command sigma started in the background, naming who stopped it, with no run, while the other works on", async () => {
  await using server = await runningServer([
    {
      tools: [
        { name: "bash", input: { command: waitFor("first"), background: true } },
        { name: "bash", input: { command: waitFor("second"), background: true } },
      ],
    },
    { text: "started both" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  await talk.say("start both")
  const started = await talk.until(
    (timeline) => answered("started both")(timeline) && timeline.state.jobs.length === 2,
    "both jobs",
  )
  // The two calls run side by side, so either may be job 1: the job is found by its command.
  expect(started.state.jobs.map((job) => job.by)).toEqual(["sigma", "sigma"])
  const first = started.state.jobs.find((job) => job.title === waitFor("first"))!
  const second = started.state.jobs.find((job) => job.title === waitFor("second"))!
  await talk.call("job/stop", { job: first.id })
  const stopped = await talk.until((timeline) => rowsOf(timeline, "inbound").length === 1, "the stopped job's report")
  expect(rowsOf(stopped, "inbound")[0]!.text).toStartWith(
    `The background command "${waitFor("first")}" was stopped by ada.\nFull output: `,
  )
  expect(stopped.state.status).toBe("idle")
  expect(stopped.state.jobs).toMatchObject([{ id: second.id }])
  await expect(talk.call("job/stop", { job: first.id })).rejects.toThrow(`job ${first.id} already ended: stopped`)

  writeFileSync(join(server.home.dir, "second"), "")
  const done = await talk.until(
    (timeline) =>
      rowsOf(timeline, "inbound").length === 2 && timeline.state.status === "idle" && timeline.state.jobs.length === 0,
    "the second job's report and the run it started",
  )
  expect(rowsOf(done, "inbound")).toMatchObject([{ status: "stopped" }, { status: "done" }])
  const calls = await talk.calls()
  expect(calls.find((call) => call.id === first.call)).toMatchObject({ background: "stopped" })
  expect(calls.find((call) => call.id === second.call)).toMatchObject({ background: "done" })
})

/** Whether the conversation's commits listed a job before any call had its result. */
const jobBeforeResult = (items: ViewWatch["items"]) => {
  let view: View | undefined
  for (const item of items) {
    view = item._tag === "view" ? item.view : applyImmutable(view, item.ops as ReadonlyArray<Op>)
    const job = Object.keys((view!.docs["jobs"] as { jobs?: object } | undefined)?.jobs ?? {}).length > 0
    const result = view!.entries.some((entry) => entry.kind === "tool_result")
    if (job || result) return job && !result
  }
  return false
}
type LiveSlot = { callId: string; status: string; output?: string }
const liveCalls = (watch: ViewWatch) =>
  (watch.view().docs["live"] as { tools?: Array<LiveSlot> } | undefined)?.tools ?? []
/** The call that holds the run, once its command printed `text`. */
const holding = async (watch: ViewWatch, text: string) => {
  await watch.until((current) => liveCalls(current).some((slot) => slot.output?.includes(text) === true))
  return liveCalls(watch)[0]!.callId
}

test("job-move, background-count: a person moves the command that holds a run to the background: it is listed as a job before its call gets a result naming them, the run answers while it works on, and its report starts a run once it ends", async () => {
  await using server = await runningServer([
    { tool: { name: "bash", input: { command: BACKGROUND_ECHO } } },
    { text: "moving on" },
    { text: "it finished" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  const view = watchView(ada.raw, talk.id)
  await talk.say("run it")
  const call = await holding(view, "started")
  expect(await talk.call("conversation/background")).toEqual({ moved: [{ call, job: "1" }], held: [] })

  const moved = await talk.until(answered("moving on"), "the run's answer after the move")
  expect(moved.state.jobs).toMatchObject([{ id: "1", by: "sigma", kind: "command", title: BACKGROUND_ECHO, call }])
  const [row] = await talk.calls()
  expect(row).toMatchObject({ name: "bash", status: "done", background: "working" })
  const result = JSON.stringify(row!.output)
  // What the command wrote before the move, then who moved it and where the rest goes.
  expect((row!.output as { text: string }).text).toStartWith(
    "started\nMoved to the background by ada as job 1; the command is still running. Its whole output is written to ",
  )
  expect(jobBeforeResult(view.items)).toBe(true)
  // A program reads the job and who moved the call beside the text.
  await view.until((watch) => watch.view().entries.some((entry) => entry.kind === "tool_result"))
  const settled = view.view().entries.find((entry) => entry.kind === "tool_result")!
  expect((settled.model as ReadonlyArray<{ details?: unknown }>)[0]!.details).toMatchObject({
    job: "1",
    movedBy: person("ada"),
  })

  writeFileSync(join(server.home.dir, "go"), "")
  const done = await talk.until(answered("it finished"), "the run the job's report started")
  expect(done.state.jobs).toEqual([])
  expect(await talk.calls()).toMatchObject([{ name: "bash", background: "done" }])
  const reports = rowsOf(done, "inbound")
  expect(reports).toMatchObject([{ source: "job", name: BACKGROUND_ECHO, status: "done" }])
  expect(reports[0]!.text).toStartWith(`The background command "${BACKGROUND_ECHO}" completed.\nstarted\nfinished\n`)
  // The file the move named holds what the command wrote before the move and after it.
  expect(result).toContain(fullOutput(reports[0]!.text)!)
  expect(readFileSync(fullOutput(reports[0]!.text)!, "utf8")).toBe("started\nfinished\n")
})

test("job-move, interrupt-wire: interrupting the run after a move stops the run and leaves the moved command working, and its end starts a run", async () => {
  using held = hold()
  await using server = await runningServer([
    { tool: { name: "bash", input: { command: BACKGROUND_ECHO } } },
    { text: "one two three", hold: held.path },
    { text: "it finished" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  const view = watchView(ada.raw, talk.id)
  await talk.say("run it")
  const call = await holding(view, "started")
  expect(await talk.call("conversation/background", { call })).toEqual({ moved: [{ call, job: "1" }], held: [] })
  await talk.until(
    (timeline) => rowsOf(timeline, "assistant").some((row) => row.streaming === true),
    "the run going on after the move",
  )

  await talk.interrupt()
  const stopped = await talk.until((timeline) => timeline.state.status === "idle", "the interrupted run's end")
  expect(rowsOf(stopped, "assistant").some((row) => row.text === "one two three")).toBe(false)
  expect(stopped.state.jobs).toMatchObject([{ id: "1", kind: "command", title: BACKGROUND_ECHO }])
  expect(rowsOf(stopped, "inbound")).toEqual([])
  expect(await talk.calls()).toMatchObject([{ name: "bash", background: "working" }])

  writeFileSync(join(server.home.dir, "go"), "")
  const done = await talk.until(answered("it finished"), "the run the job's report started")
  expect(done.state.jobs).toEqual([])
  expect(rowsOf(done, "inbound")).toMatchObject([{ source: "job", status: "done" }])
  expect(await talk.calls()).toMatchObject([{ name: "bash", background: "done" }])
})

test("job-move, approval-ask: a move leaves a call that waits for a person, saying it has not started, and once allowed it runs as its call", async () => {
  await using server = await runningServer([call("bash", { command: "echo hi" }), { text: "all done" }])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "ask" })
  await talk.say("run it")
  const approval = await talk.approval()
  const [waiting] = rowsOf(talk.timeline(), "call")
  expect(await talk.call("conversation/background")).toEqual({
    moved: [],
    held: [{ call: waiting!.id, reason: "it has not started" }],
  })
  await talk.allow(approval)
  const done = await talk.until(answered("all done"))
  expect(done.state.jobs).toEqual([])
  const [row] = await talk.calls()
  expect(row).toMatchObject({ name: "bash", status: "done" })
  expect(row!.background).toBeUndefined()
})

test("job-move, job-stop: job/stop stops a command a person moved, naming who stopped it, and its call reads stopped", async () => {
  await using server = await runningServer([call("bash", { command: BACKGROUND_ECHO }), { text: "moving on" }])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  const view = watchView(ada.raw, talk.id)
  await talk.say("run it")
  const moving = await holding(view, "started")
  await talk.call("conversation/background")
  await talk.until(answered("moving on"), "the run's answer after the move")
  await talk.call("job/stop", { job: "1" })
  const stopped = await talk.until((timeline) => rowsOf(timeline, "inbound").length === 1, "the stopped job's report")
  expect(rowsOf(stopped, "inbound")[0]!.text).toStartWith(
    `The background command "${BACKGROUND_ECHO}" was stopped by ada.`,
  )
  expect(stopped.state).toMatchObject({ status: "idle", jobs: [] })
  expect(await talk.calls()).toMatchObject([{ id: moving, background: "stopped" }])
})

test("job-move: a move moves nothing in an idle conversation, says a call it names holds no run, and leaves a code mode script holding the run, saying why", async () => {
  const code = `await tools.bash({ command: ${JSON.stringify(waitFor("go"))} })`
  await using server = await runningServer([call("codemode", { code }), { text: "the script ended" }])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ model: "script-code-mode", approvals: "auto" })
  const view = watchView(ada.raw, talk.id)
  expect(await talk.call("conversation/background")).toEqual({ moved: [], held: [] })
  expect(await talk.call("conversation/background", { call: "nope" })).toEqual({
    moved: [],
    held: [{ call: "nope", reason: "call nope holds no run" }],
  })

  await talk.say("run the script")
  // The script's own command runs: the script holds the run with it.
  await view.until(
    (watch) =>
      (watch.view().docs["live"] as { nestedTools?: Array<LiveSlot> } | undefined)?.nestedTools?.some(
        (slot) => slot.status === "running",
      ) === true,
  )
  const script = liveCalls(view)[0]!.callId
  expect(await talk.call("conversation/background")).toEqual({
    moved: [],
    held: [{ call: script, reason: "the codemode call runs nothing that can be moved to the background" }],
  })
  expect(talk.timeline().state).toMatchObject({ status: "working", jobs: [] })

  writeFileSync(join(server.home.dir, "go"), "")
  const done = await talk.until(answered("the script ended"), "the script's end")
  expect(done.state.jobs).toEqual([])
  expect(await talk.calls()).toMatchObject([{ name: "codemode", status: "done" }])
})

test("job-command: a command started in the background is stopped at its time limit, and its report names the limit and the timeout argument", async () => {
  await using server = await runningServer([
    { tool: { name: "bash", input: { command: "echo waiting; sleep 60", background: true, timeout: 1 } } },
    { text: "started it" },
    { text: "it ran out of time" },
  ])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "auto" })
  await talk.say("run it in the background")
  const done = await talk.until(answered("it ran out of time"), "the run the job's report started")
  expect(await talk.calls()).toMatchObject([{ name: "bash", background: "failed" }])
  const reports = rowsOf(done, "inbound")
  expect(reports).toMatchObject([{ source: "job", status: "failed" }])
  expect(reports[0]!.text).toStartWith('The background command "echo waiting; sleep 60" failed.\nwaiting\n')
  expect(reports[0]!.text).toContain(
    "[error] Command was stopped at its time limit of 1 seconds; pass the timeout argument, in seconds, to allow a command longer",
  )
})

const BACKGROUND_WAKE =
  "Use the Bash tool with run_in_background set to true to run: sleep 8; echo done. Do not wait for it. Reply with exactly: started"

test("claude-job-card, background-count: a background command's call reads working while it works and done after, the conversation lists it as a job meanwhile, and its report comes before Sigma's follow-up", async () => {
  using claude = new FakeClaude("bash_background_wake").holdBefore("task_notification")
  await using server = await runningServer([], { claude: claude.options })
  await using ada = await testClient(server.home)
  const talk = await ada.start({ provider: "claude", approvals: "auto" })
  await talk.say(BACKGROUND_WAKE)
  await talk.until((timeline) => timeline.state.status === "idle" && timeline.state.jobs.length === 1, "the job")
  await claude.logged((fake) => fake.holding())
  expect(talk.timeline().state.jobs).toMatchObject([
    { kind: "command", title: "Start background sleep-then-echo command" },
  ])
  expect(await talk.calls()).toMatchObject([{ name: "Bash", background: "working" }])
  const page = (await talk.call("timeline/rows")).rows as ReadonlyArray<TimelineRow>
  expect(page.filter((row) => row._tag === "call")).toMatchObject([{ name: "Bash", background: "working" }])

  claude.release()
  const done = await talk.until(
    answered("The background command finished with exit code 0. Its output was `done`."),
    "Claude's follow-up",
  )
  expect(done.state.jobs).toEqual([])
  expect(await talk.calls()).toMatchObject([{ name: "Bash", background: "done" }])
  const report = done.rows.findIndex((row) => row._tag === "inbound")
  expect(done.rows[report]).toMatchObject({
    source: "job",
    name: "Start background sleep-then-echo command",
    status: "done",
    text: 'Background command "Start background sleep-then-echo command" completed (exit code 0)',
  })
  expect(done.rows.findLastIndex((row) => row._tag === "assistant")).toBeGreaterThan(report)
})

test("codemode-nested-policy, approval-ask: a client reads the command of a script's call that waits for a person, and allowing it lets the script go on", async () => {
  const code = 'await tools.bash({ command: "echo nested-hello" })'
  await using server = await runningServer([call("codemode", { code }), { text: "all done" }])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ model: "script-code-mode", approvals: "ask" })
  await talk.say("run it")
  const approval = await talk.approval()
  expect(approval).toMatchObject({ name: "bash", subject: "echo nested-hello" })
  // The call the script made has no row: the script's call waits on its approval.
  expect(rowsOf(talk.timeline(), "call")).toMatchObject([
    { name: "codemode", status: "waiting", approval: approval.approval },
  ])
  await talk.allow(approval)
  await talk.until(answered("all done"))
})

test("approval-ask, approval-wire: a denied call reads as denied by the person, with the denial as its output and no harness tags, and the run goes on", async () => {
  await using server = await runningServer([call("bash", { command: "echo never-ran" }), { text: "carrying on" }])
  await using ada = await testClient(server.home)
  const talk = await ada.start({ approvals: "ask" })
  await talk.say("run it")
  await talk.deny(await talk.approval())
  await talk.until(answered("carrying on"))
  // The denial whole, so no <harness> tag and nothing the command would have printed.
  expect(await talk.calls()).toMatchObject([
    {
      name: "bash",
      status: "denied",
      answer: { allow: false, author: ada.author },
      output: { text: "denied by ada: the person did not allow this call" },
    },
  ])
})

test("skills-attach, image-attach: a person's message reads with the skills it named and the images sent with it, to the client that watched and one that opens it later", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using server = await runningServer([], { openai: fake.options() })
  await Bun.write(
    join(server.home.dir, "skills", "ship", "SKILL.md"),
    "---\nname: ship\ndescription: Ship it\n---\nShip.",
  )
  await signIn(server.home)
  await using ada = await testClient(server.home)
  const talk = await ada.start({ provider: "openai" })
  const image = { name: "Screen Shot.png", data: Buffer.from(png(3, 2)).toString("base64"), mimeType: "image/png" }
  await talk.call("conversation/submit", { text: "$ship it now", requestId: crypto.randomUUID(), images: [image] })
  const watched = await talk.until(
    (timeline) => timeline.state.status === "idle" && rowsOf(timeline, "assistant").length === 1,
    "the answer",
  )
  const sent = { text: "$ship it now", skills: ["ship"], images: ["Screen Shot.png"] }
  expect(rowsOf(watched, "user")).toMatchObject([sent])
  await using bo = await testClient(server.home, person("bo"))
  const later = await bo.open(talk.id).until(() => true)
  expect(rowsOf(later, "user")).toMatchObject([sent])
})

test("subagent-claude: the call that started Claude's subagent reads as an agent with its title and type, done, and the parent's answer is the report", async () => {
  using claude = new FakeClaude("subagent")
  await using server = await runningServer([], { claude: claude.options })
  await using ada = await testClient(server.home)
  const talk = await ada.start({ provider: "claude", approvals: "auto" })
  await talk.say("go")
  await talk.until(answered("The gnome lives under the floor."), "the parent's answer")
  const agents = (await talk.calls()).filter((row) => row.kind === "agent")
  // What the subagent said is in its own conversation, not in a frame its harness wraps the report in.
  expect(agents[0]).not.toHaveProperty("output")
  expect(agents).toMatchObject([
    {
      name: "Agent",
      subject: "Locate gnome in notes.txt",
      status: "done",
      agent: { title: "Locate gnome in notes.txt", agentType: "general-purpose", state: "done" },
    },
  ])
})
