// The hosted process's rule for a harness's work outside a run, with no harness: a scripted adapter whose connection
// the test speaks for (`support/scripted.ts`). No wire test can reach a second adapter yet, so these hold the rule
// every adapter shares, as Claude Code's provider tests hold its translation.
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { JOB_REPORT_KIND, JobsDoc, reportInput, SIGMA_JOBS } from "@sigma/harness"
import { type Frame } from "../src/index.ts"
import { answered, ask, entries, idle, lines, open, run, said, type Scripted } from "./support/scripted.ts"

const command = (id: string, background = true): Frame => ({
  type: "job",
  id,
  call: `call-${id}`,
  kind: "command",
  title: `sleep ${id}`,
  background,
})

/** Completes once a run serves the process's turn: the main loop's callbacks wait for that run (F10). */
const served = (process: Scripted) => Effect.promise(() => process.host.callbacks(undefined))
test("hosted-outside-a-run: a job that outlives its run reports in a wake run, which sends the harness nothing", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { harness, conversation, opened } = scripted
      const process = yield* ask(
        scripted,
        conversation,
        "start it",
        said("started", "r1"),
        command("j1"),
        answered,
        idle,
      )
      const jobs = Object.values((yield* harness.session.snapshot(JobsDoc, conversation.id))?.jobs ?? {})
      expect(jobs.map((job) => [job.task, job.state])).toEqual([["j1", "working"]])

      process.say({ type: "job-ended", id: "j1", status: "completed", summary: "slept" }, { type: "woke" })
      yield* served(process)
      process.say(said("it slept", "r2"), answered, idle)
      yield* conversation.waitForIdle

      expect(lines(yield* entries(conversation))).toEqual([
        "user: start it",
        "assistant: started",
        "run_end",
        "report j1: slept",
        "assistant: it slept",
        "run_end",
      ])
      expect(process.sent.length).toBe(1)
      expect(opened.length).toBe(1)
      const ended = Object.values((yield* harness.session.snapshot(JobsDoc, conversation.id))?.jobs ?? {})
      expect(ended.map((job) => [job.task, job.state])).toEqual([["j1", "done"]])
    }),
  )
})

test("hosted-outside-a-run: a job the harness stops by itself reports once, in a wake run, with what the harness said", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { harness, conversation } = scripted
      const process = yield* ask(
        scripted,
        conversation,
        "start it",
        said("started", "r1"),
        command("j1"),
        answered,
        idle,
      )
      process.say({ type: "job-ended", id: "j1", status: "stopped", summary: "killed by the model" }, { type: "woke" })
      yield* served(process)
      process.say(said("it was killed", "r2"), answered, idle)
      yield* conversation.waitForIdle

      expect(lines(yield* entries(conversation))).toEqual([
        "user: start it",
        "assistant: started",
        "run_end",
        `report j1: The background command "sleep j1" was stopped.`,
        "assistant: it was killed",
        "run_end",
      ])
      const ended = Object.values((yield* harness.session.snapshot(JobsDoc, conversation.id))?.jobs ?? {})
      expect(ended.map((job) => [job.task, job.state, job.summary])).toEqual([["j1", "stopped", "killed by the model"]])
    }),
  )
})

test("hosted-outside-a-run: a job that ends while its run serves reports in that run, before its answer", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { conversation } = scripted
      yield* ask(
        scripted,
        conversation,
        "start it",
        command("j1"),
        { type: "job-ended", id: "j1", status: "completed", summary: "slept" },
        said("it slept", "r1"),
        answered,
        idle,
      )
      expect(lines(yield* entries(conversation))).toEqual([
        "user: start it",
        "report j1: slept",
        "assistant: it slept",
        "run_end",
      ])
    }),
  )
})

test("hosted-outside-a-run: a wake with no job's end before it is committed as the harness continuing on its own", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { conversation } = scripted
      const process = yield* ask(scripted, conversation, "hello", said("hi", "r1"), answered, idle)
      process.say({ type: "woke" })
      yield* served(process)
      process.say(said("a wakeup", "r2"), answered, idle)
      yield* conversation.waitForIdle
      const all = yield* entries(conversation)
      expect(lines(all)).toEqual([
        "user: hello",
        "assistant: hi",
        "run_end",
        "report: Scripted continued on its own.",
        "assistant: a wakeup",
        "run_end",
      ])
      expect(all.find((entry) => entry.kind === JOB_REPORT_KIND)!.data).toBeUndefined()
      expect(process.sent.length).toBe(1)
    }),
  )
})

test("hosted-outside-a-run: a run ends when the harness's turn is over, not at an answer the turn goes on past", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { conversation } = scripted
      yield* ask(
        scripted,
        conversation,
        "go",
        said("first", "r1"),
        answered,
        { type: "began" },
        said("second", "r2"),
        answered,
        idle,
      )
      expect(lines(yield* entries(conversation))).toEqual([
        "user: go",
        "assistant: first",
        "assistant: second",
        "run_end",
      ])
    }),
  )
})

test("hosted-outside-a-run: a call the harness makes in a turn it began by itself waits for the wake run, and is committed in it", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { conversation } = scripted
      const process = yield* ask(scripted, conversation, "start it", command("j1"), answered, idle)
      process.say({ type: "job-ended", id: "j1", status: "completed", summary: "slept" }, { type: "woke" })
      // Asked before any run serves the wake: it resolves with the wake run's callbacks.
      const callbacks = process.host.callbacks(undefined)
      const call = { type: "toolCall" as const, id: "call-read", name: "read", arguments: { path: "a" } }
      process.say({ type: "said", response: "r2", content: [call] })
      yield* Effect.promise(async () => (await callbacks).beforeRun(call))
      process.say(
        { type: "results", results: [{ call: "call-read", text: "contents", isError: false }] },
        said("read it", "r3"),
        answered,
        idle,
      )
      yield* conversation.waitForIdle
      expect(lines(yield* entries(conversation))).toEqual([
        "user: start it",
        "run_end",
        "report j1: slept",
        "call read",
        "result: contents",
        "assistant: read it",
        "run_end",
      ])
    }),
  )
})

test("hosted-outside-a-run: a job a wake turn starts and ends before the wake run attaches is still hosted, ends, and reports", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { harness, conversation } = scripted
      const process = yield* ask(scripted, conversation, "start it", command("j1"), answered, idle)
      // Said at once, before any run attaches: the wake run takes them held.
      process.say(
        { type: "job-ended", id: "j1", status: "completed", summary: "slept" },
        { type: "woke" },
        command("j2"),
        { type: "job-ended", id: "j2", status: "completed", summary: "slept again" },
        said("both slept", "r2"),
        answered,
        idle,
      )
      yield* Effect.promise(() => process.host.callbacks(undefined))
      yield* conversation.waitForIdle
      expect(lines(yield* entries(conversation))).toEqual([
        "user: start it",
        "run_end",
        "report j1: slept",
        "report j2: slept again",
        "assistant: both slept",
        "run_end",
      ])
      const jobs = Object.values((yield* harness.session.snapshot(JobsDoc, conversation.id))?.jobs ?? {})
      expect(jobs.map((job) => [job.task, job.state])).toEqual([
        ["j1", "done"],
        ["j2", "done"],
      ])
    }),
  )
})

test("hosted-outside-a-run: a background job the harness starts as its run is stopped is a job of the conversation from the next run on, and its end reports", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { harness, conversation } = scripted
      const jobs = Effect.map(harness.session.snapshot(JobsDoc, conversation.id), (doc) =>
        Object.values(doc?.jobs ?? {}).map((job) => [job.task, job.state]),
      )
      yield* conversation.submit({ type: "input", content: "start it" })
      const process = yield* Effect.promise(() => scripted.firstOpened)
      yield* Effect.promise(() => process.untilSent(1))
      process.say(said("starting", "r0"))
      // The harness had started the command when the stop reached it, and says so before it ends its turn.
      process.atInterrupt.push(command("j1"))
      yield* conversation.abort()

      yield* ask(scripted, conversation, "again", said("still here", "r1"), answered, idle)
      expect(yield* jobs).toEqual([["j1", "working"]])

      process.say({ type: "job-ended", id: "j1", status: "completed", summary: "slept" }, { type: "woke" })
      yield* served(process)
      process.say(said("it slept", "r2"), answered, idle)
      yield* conversation.waitForIdle
      expect(yield* jobs).toEqual([["j1", "done"]])
      expect(lines(yield* entries(conversation)).slice(-6)).toEqual([
        "user: again",
        "assistant: still here",
        "run_end",
        "report j1: slept",
        "assistant: it slept",
        "run_end",
      ])
    }),
  )
})

test("hosted-outside-a-run: a command the harness moves to the background as its run is stopped, and which ends before the next run, is recorded by the run its end starts, with its report", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { harness, conversation } = scripted
      yield* conversation.submit({ type: "input", content: "run it" })
      const process = yield* Effect.promise(() => scripted.firstOpened)
      yield* Effect.promise(() => process.untilSent(1))
      process.say(command("j1", false))
      // The harness moved the command, as at the command's timeout, when the stop reached it.
      process.atInterrupt.push({ type: "job-moved", id: "j1" })
      yield* conversation.abort()

      process.say({ type: "job-ended", id: "j1", status: "completed", summary: "slept" }, { type: "woke" })
      yield* served(process)
      process.say(said("it slept", "r1"), answered, idle)
      yield* conversation.waitForIdle
      const jobs = Object.values((yield* harness.session.snapshot(JobsDoc, conversation.id))?.jobs ?? {})
      expect(jobs.map((job) => [job.task, job.state])).toEqual([["j1", "done"]])
      expect(lines(yield* entries(conversation)).slice(-3)).toEqual([
        "report j1: slept",
        "assistant: it slept",
        "run_end",
      ])
    }),
  )
})

test("hosted-outside-a-run: a subagent the harness moves to the background as its run is stopped, and which ends before the next run, is recorded ended by the run its end starts", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { harness, conversation } = scripted
      const jobs = Effect.map(harness.session.snapshot(JobsDoc, conversation.id), (doc) =>
        Object.values(doc?.jobs ?? {}).map((job) => [job.task, job.kind, job.state]),
      )
      yield* conversation.submit({ type: "input", content: "ask a helper" })
      const process = yield* Effect.promise(() => scripted.firstOpened)
      yield* Effect.promise(() => process.untilSent(1))
      process.say({ type: "job", id: "a1", call: "call-a1", kind: "agent", title: "helper", background: false })
      // Completes once the run hosts the subagent, in a conversation of its own.
      yield* Effect.promise(() => process.host.callbacks("a1"))
      expect(yield* jobs).toEqual([])
      process.atInterrupt.push({ type: "job-moved", id: "a1" })
      yield* conversation.abort()

      process.say({ type: "job-ended", id: "a1", status: "completed", summary: "helped" }, { type: "woke" })
      yield* served(process)
      process.say(said("it helped", "r1"), answered, idle)
      yield* conversation.waitForIdle
      expect(yield* jobs).toEqual([["a1", "agent", "done"]])
    }),
  )
})

test("hosted-outside-a-run: a turn-over the harness said before it took a run's prompt does not end that run", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { conversation } = scripted
      const process = yield* ask(scripted, conversation, "hello", said("hi", "r1"), answered, idle)
      // A turn of its own that no run serves and that wakes nothing, as when a prompt wins the race with its wake: held
      // until the next run, which has sent its prompt by the time it takes them.
      process.sayBefore(said("on its own", "r2"), answered, idle)
      yield* ask(scripted, conversation, "again", said("hi again", "r3"), answered, idle)
      expect(lines(yield* entries(conversation))).toEqual([
        "user: hello",
        "assistant: hi",
        "run_end",
        "user: again",
        "assistant: on its own",
        "assistant: hi again",
        "run_end",
      ])
    }),
  )
})

test("hosted-outside-a-run, job-command: the report of a job sigma ran, such as its own bash command started in the background, is sent to the harness", async () => {
  await run(
    Effect.gen(function* () {
      const scripted = yield* open()
      const { conversation } = scripted
      const process = yield* ask(scripted, conversation, "start it", said("started", "r1"), answered, idle)
      const text = 'The background command "sleep 1" completed.'
      yield* conversation.submit(
        reportInput(
          {
            text,
            data: { job: "1", by: SIGMA_JOBS, kind: "command", title: "sleep 1", call: "call-1", status: "done" },
          },
          "job:1",
        ),
      )
      yield* Effect.promise(() => process.untilSent(2))
      expect(process.sent[1]).toEqual([text])
      process.say(said("it slept", "r2"), answered, idle)
      yield* conversation.waitForIdle
      expect(lines(yield* entries(conversation))).toEqual([
        "user: start it",
        "assistant: started",
        "run_end",
        `report 1: ${text}`,
        "assistant: it slept",
        "run_end",
      ])
    }),
  )
})
