// Gemini through agy: a real server in process, driven as a raw JSON-RPC client, with agy played by the fake `agy`
// replaying a recorded `agy acp` process per spawn (fixtures/agy, recorded with Gemini 4 Hydrogen at low thinking).
import { expect, setDefaultTimeout, test } from "bun:test"
import type { ScriptStep } from "@sigma/models"
import type { AuthState, EntryRecord, ProviderModels, ProviderSnapshot } from "@sigma/protocol"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { FakeAgy } from "./support/agy.ts"
import { TestTargets } from "./support/targets.ts"
import { errorTag, RawClient, TEST_TIMEOUT } from "./support/raw.ts"
import {
  hold,
  person,
  runEnds,
  runningServer,
  settled,
  speaking,
  submit,
  transcript,
  type ViewWatch,
  watchView,
  type ServerOptions,
  waitClock,
} from "./support/server.ts"

setDefaultTimeout(TEST_TIMEOUT)

const MODEL = "gemini-4-hydrogen"

type Approvals = { requests: Record<string, { tool: string; arguments: Record<string, unknown> }> }
const approvalsOf = (watch: ViewWatch) => watch.view().docs["approvals"] as Approvals | undefined
const waitingApproval = async (watch: ViewWatch) => {
  await watch.until((current) => Object.keys(approvalsOf(current)?.requests ?? {}).length > 0)
  return Object.keys(approvalsOf(watch)!.requests)[0]!
}
const results = (entries: ReadonlyArray<EntryRecord>) =>
  entries
    .filter((entry) => entry.kind === "tool_result")
    .map((entry) => {
      const message = entry.model![0] as { content: Array<{ text?: string }>; isError: boolean; toolCallId: string }
      return {
        call: message.toolCallId,
        text: message.content.map((b) => b.text ?? "").join(""),
        isError: message.isError,
      }
    })
const calls = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "assistant"
      ? (
          entry.model![0] as { content: Array<{ type: string; id?: string; name?: string; arguments?: unknown }> }
        ).content
          .filter((block) => block.type === "toolCall")
          .map((block) => ({ id: block.id!, name: block.name!, arguments: block.arguments }))
      : [],
  )
const usageOf = (watch: ViewWatch) =>
  watch.view().docs["usage"] as { models?: Record<string, { input: number; output: number; cacheRead: number }> }

const conversationWith = async (
  agy: FakeAgy,
  ask: Record<string, string> = {},
  options: ServerOptions = {},
  script: ReadonlyArray<ScriptStep> = [],
) => {
  let server = await runningServer(script, { ...options, agy: agy.options })
  let client = await RawClient.connect(server.home.socket)
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: server.home.dir,
      provider: "agy",
      model: MODEL,
      effort: "low",
      approvals: "ask",
      ...ask,
    })
  ).result.conversation as string
  let view = watchView(client, conversation)
  await view.until(() => true)
  return {
    get server() {
      return server
    },
    get client() {
      return client
    },
    conversation,
    get view() {
      return view
    },
    submit: (text: string, steer = false) =>
      submit(client, conversation, text, crypto.randomUUID(), person("ada"), steer),
    answer: async (allow: boolean) => {
      const approval = await waitingApproval(view)
      await client.call("approval/resolve", { conversation, approval, author: person("ada"), allow })
    },
    /** Stops the server and starts another on the same home, as a person's restart does. */
    restart: async () => {
      client.close()
      await server.stop()
      server = await runningServer(script, { ...options, agy: agy.options, home: server.home })
      client = await RawClient.connect(server.home.socket)
      view = watchView(client, conversation)
      await view.until(() => true)
    },
    [Symbol.asyncDispose]: async () => {
      client.close()
      await server[Symbol.asyncDispose]()
    },
  }
}

test("gemini-answer, provider-agy, worker-section: Gemini's answer through agy is committed as sigma's message, with what the turn spent", async () => {
  using agy = new FakeAgy("text")
  await using session = await conversationWith(agy)
  await session.submit("Reply with exactly: fixture text ok")
  await session.view.until(settled(1))
  expect(transcript(session.view.view().entries)).toEqual([
    "user: Reply with exactly: fixture text ok",
    "assistant: fixture text ok",
    "run_end: answered",
  ])
  expect(agy.prompts()).toEqual(["Reply with exactly: fixture text ok"])
  // The recorded result's usage: 9601 input and 33 output tokens.
  expect(usageOf(session.view).models?.[`agy/${MODEL}`]).toMatchObject({ input: 9601, output: 33, cacheRead: 0 })
  // The session opened with the conversation's model and thinking level, and sigma's Stop hook beside it.
  const [opened] = agy.received("session/new")
  expect(opened.params.additionalDirectories).toHaveLength(1)
  // agy is offered sigma's worker tools on one MCP server, sigma's bridge, and its prompt gains their section by the
  // names agy gives them.
  expect(opened.params.mcpServers).toEqual([
    { name: "sigma", command: expect.any(String), args: expect.arrayContaining(["mcp-bridge"]), env: [] },
  ])
  const appended: string = opened.params._meta.antigravity.systemPrompt.append
  expect(appended).toStartWith("Workers. This session can start workers with the mcp_sigma_start_worker tool.")
  expect(appended).toContain("Every worker you start, on your provider too, starts from your message alone")
  expect(agy.received("session/set_config_option").map((frame) => [frame.params.configId, frame.params.value])).toEqual(
    [
      ["model", MODEL],
      ["thought_level", "low"],
    ],
  )
})

test("worker-gemini-parent, worker-answer: Gemini starts a worker through sigma's MCP bridge and reads its answer with wait_worker; agy's own asks for sigma's tools are allowed at once and nobody is asked", async () => {
  using agy = new FakeAgy("worker_parent")
  // The recording's worker answered while wait_worker waited. One that answered sooner would be steered to agy as a
  // prompt, which a replay cannot follow, so the worker holds its answer until Gemini's call is in.
  using held = hold()
  await using session = await conversationWith(agy, {}, {}, [
    { agent: "/root/helper", text: "hello from the worker", hold: held.path },
  ])
  await session.submit(
    "Use the mcp_sigma_start_worker tool with task_name helper, provider script and message: Say hello. Then call mcp_sigma_wait_worker, and reply with exactly the text the worker sent.",
  )
  await session.view.until((watch) => calls(watch.seen()).some((call) => call.name === "wait_worker"))
  const listed = (await session.client.call("conversation/list")).result as Array<{ id: string; lineage?: object }>
  const worker = watchView(session.client, listed.find((conversation) => conversation.lineage !== undefined)!.id)
  await worker.until(speaking)
  held.release()
  await session.view.until(settled(1))
  const entries = session.view.view().entries
  // Each call is committed once, under sigma's name, with the arguments agy passed over MCP: not agy's toolSummary.
  expect(calls(entries).map(({ name, arguments: args }) => ({ name, arguments: args }))).toEqual([
    { name: "start_worker", arguments: { message: "Say hello", provider: "script", task_name: "helper" } },
    { name: "wait_worker", arguments: {} },
  ])
  expect(results(entries).map(({ text, isError }) => ({ text: JSON.parse(text), isError }))).toEqual([
    { text: { task_name: "/root/helper" }, isError: false },
    {
      text: {
        timed_out: false,
        received: [{ from: "/root/helper", kind: "final_answer", text: "hello from the worker" }],
      },
      isError: false,
    },
  ])
  expect(transcript(entries).slice(-2)).toEqual(["assistant: hello from the worker", "run_end: answered"])
  // agy's permission requests for the two calls were allowed at once, and no approval reached a person.
  expect(
    agy
      .received()
      .filter((frame) => frame.result?.outcome !== undefined)
      .map((frame) => frame.result.outcome),
  ).toEqual([
    { outcome: "selected", optionId: "allow" },
    { outcome: "selected", optionId: "allow" },
  ])
  expect(session.view.seen().filter((entry) => entry.kind === "approval")).toEqual([])
  // agy heard each result over the bridge.
  expect(agy.mcpAnswers().map((answer) => answer.result?.content?.[0]?.text)).toContain(
    '{"timed_out":false,"received":[{"from":"/root/helper","kind":"final_answer","text":"hello from the worker"}]}',
  )
  // The bridge's socket goes with the process.
  await session.server.stop()
  await agy.logged((fake) => fake.log().some((entry) => entry.exited !== undefined))
  expect(readdirSync(join(session.server.home.dir, "bridges"))).toEqual([])
})

test("worker-gemini-parent, worker-wait: a Gemini parent's wait returns timed out within 150 s, before agy would cut the call, saying to wait again", async () => {
  using agy = new FakeAgy("worker_wait_limit")
  const wait = await waitClock("150 seconds")
  // The worker's call waits on a person nobody is, so it never answers.
  await using session = await conversationWith(agy, {}, { clock: wait.clock }, [
    { agent: "/root/slow", tool: { name: "bash", input: { command: "echo made" } } },
  ])
  await session.submit(
    "Use the mcp_sigma_start_worker tool with task_name slow, provider script and message: Make it. Then call mcp_sigma_wait_worker once with timeout_ms 600000, and reply with exactly what it returned, without calling it again.",
  )
  await wait.began()
  await wait.advance()
  await session.view.until(settled(1))
  const entries = session.view.view().entries
  expect(calls(entries).map((call) => call.name)).toEqual(["start_worker", "wait_worker"])
  expect(JSON.parse(results(entries)[1]!.text)).toEqual({
    timed_out: true,
    received: [],
    message: "Waited 150000ms, the longest one call can wait here; call wait_worker again to keep waiting.",
  })
  expect(runEnds(session.view.seen()).map((end) => end.outcome)).toEqual(["answered"])
})

const reportsOf = (entries: ReadonlyArray<EntryRecord>) =>
  entries.filter((entry) => entry.kind === "job_report").map((entry) => entry.data)
const jobsOf = (watch: ViewWatch) =>
  Object.values((watch.view().docs["jobs"] as { jobs: Record<string, object> } | undefined)?.jobs ?? {})

test("gemini-approval: a command Gemini wants to run waits for a person, showing the command, and agy hears the allow", async () => {
  using agy = new FakeAgy("approval_allowed")
  await using session = await conversationWith(agy)
  await session.submit("Run the shell command `touch allowed.txt`, then reply with exactly: touched")
  const approval = await waitingApproval(session.view)
  expect(approvalsOf(session.view)!.requests[approval]).toMatchObject({
    tool: "run_command",
    arguments: expect.objectContaining({ CommandLine: "touch allowed.txt" }),
  })
  await session.answer(true)
  await session.view.until(settled(1))
  const [call] = calls(session.view.seen())
  expect(call).toMatchObject({ name: "run_command" })
  expect(results(session.view.seen())).toEqual([
    { call: call!.id, text: expect.stringContaining("Created At"), isError: false },
  ])
  expect(transcript(session.view.seen()).slice(-2)).toEqual(["assistant: touched", "run_end: answered"])
  expect(agy.received().filter((frame) => frame.method === undefined)).toEqual([
    expect.objectContaining({ result: { outcome: { outcome: "selected", optionId: "allow" } } }),
  ])
})

test("job-move, gemini-approval: moving the call that holds an agy conversation's run moves nothing and says agy cannot move a running call, and the call goes on to its result", async () => {
  using agy = new FakeAgy("approval_allowed")
  await using session = await conversationWith(agy)
  await session.submit("Run the shell command `touch allowed.txt`, then reply with exactly: touched")
  await waitingApproval(session.view)
  const [call] = calls(session.view.seen())
  const answer = await session.client.call("conversation/background", {
    conversation: session.conversation,
    author: person("ada"),
  })
  expect(answer.result).toEqual({ moved: [], held: [{ call: call!.id, reason: "agy cannot move a running call" }] })
  await session.answer(true)
  await session.view.until(settled(1))
  expect(results(session.view.seen())).toMatchObject([{ call: call!.id, isError: false }])
  expect(jobsOf(session.view)).toEqual([])
})

test("gemini-deny: a denied call's result says the person did not allow it, and the run ends with no answer", async () => {
  using agy = new FakeAgy("approval_denied")
  await using session = await conversationWith(agy)
  await session.submit("Run the shell command `touch denied.txt`, then reply with exactly: touched")
  await session.answer(false)
  await session.view.until(settled(1))
  const [call] = calls(session.view.seen())
  expect(results(session.view.seen())).toEqual([
    { call: call!.id, text: "the person did not allow this call", isError: true },
  ])
  expect(transcript(session.view.seen()).at(-1)).toBe("run_end: answered")
  expect(transcript(session.view.seen()).filter((line) => line.startsWith("assistant: touched"))).toEqual([])
  expect(agy.received().filter((frame) => frame.method === undefined)).toEqual([
    expect.objectContaining({ result: { outcome: { outcome: "selected", optionId: "deny" } } }),
  ])
})

test("gemini-steer: a steer sent while Gemini works reaches agy in the same run", async () => {
  using agy = new FakeAgy("steer")
  await using session = await conversationWith(agy)
  await session.submit("Run the shell command `touch steered.txt`, then reply with exactly: done")
  await waitingApproval(session.view)
  await session.submit("Also end your reply with the word BANANA.", true)
  await session.answer(true)
  await session.view.until(settled(1))
  expect(agy.prompts()).toEqual([
    "Run the shell command `touch steered.txt`, then reply with exactly: done",
    "Also end your reply with the word BANANA.",
  ])
  expect(transcript(session.view.seen()).slice(-2)).toEqual(["assistant: done\n\nBANANA", "run_end: answered"])
  expect(runEnds(session.view.seen())).toHaveLength(1)
})

test("gemini-interrupt: stopping a run cancels agy's turn, and the same process takes the next prompt", async () => {
  using agy = new FakeAgy("interrupt")
  await using session = await conversationWith(agy)
  await session.submit("Write a 600-word essay about rivers.")
  await session.view.until(
    (watch) => (watch.view().docs["live"] as { generation?: object } | undefined)?.generation !== undefined,
  )
  await session.client.call("conversation/interrupt", { author: person("ada"), conversation: session.conversation })
  await session.view.until(settled(1))
  expect(runEnds(session.view.seen())).toEqual([expect.objectContaining({ outcome: "interrupted" })])
  expect(agy.received("session/cancel")).toHaveLength(1)

  await session.submit("Reply with exactly: after the stop")
  await session.view.until(settled(2))
  expect(transcript(session.view.seen()).slice(-2)).toEqual(["assistant: after the stop", "run_end: answered"])
  expect(agy.spawns()).toBe(1)
})

test("gemini-resume: after a restart a new agy process loads the session, sets the model again, and is told only the new prompt", async () => {
  using agy = new FakeAgy("restart")
  await using session = await conversationWith(agy)
  await session.submit("Remember the word PLUM. Reply with exactly: noted")
  await session.view.until(settled(1))
  await session.restart()
  await session.submit("Which word did I ask you to remember? Reply with that word only.")
  await session.view.until(settled(2))
  const [opened] = agy.received("session/new")
  const [loaded] = agy.received("session/load")
  expect(loaded).toMatchObject({ spawn: 1, params: { sessionId: opened.result?.sessionId ?? expect.any(String) } })
  expect(agy.received("session/set_config_option").filter((frame) => frame.spawn === 1)).toHaveLength(2)
  expect(agy.prompts()).toEqual([
    "Remember the word PLUM. Reply with exactly: noted",
    "Which word did I ask you to remember? Reply with that word only.",
  ])
  // The load's replay of the first turn is not committed again.
  expect(transcript(session.view.seen())).toEqual([
    "user: Remember the word PLUM. Reply with exactly: noted",
    "assistant: noted",
    "run_end: answered",
    "user: Which word did I ask you to remember? Reply with that word only.",
    "assistant: PLUM",
    "run_end: answered",
  ])
})

test("gemini-job: a command still running at agy's turn-over is a job; its end is a report, and Gemini's answer comes in a wake run", async () => {
  using agy = new FakeAgy("background_wake")
  await using session = await conversationWith(agy, { approvals: "auto" })
  await session.submit("Run the shell command `sleep 30; echo bg-marker` and tell me what it printed.")
  await session.view.until(settled(2))
  const told = transcript(session.view.seen())
  expect(told[0]).toBe("user: Run the shell command `sleep 30; echo bg-marker` and tell me what it printed.")
  expect(told.slice(-5)).toEqual([
    expect.stringMatching(/^assistant: I have started the command .* once it finishes\.$/s),
    "run_end: answered",
    expect.stringMatching(/^report: /),
    expect.stringMatching(/^assistant: .*bg-marker/s),
    "run_end: answered",
  ])
  const [call] = calls(session.view.seen())
  expect(results(session.view.seen())).toEqual([
    { call: call!.id, text: "still running in the background; its end comes as a report", isError: false },
  ])
  expect(reportsOf(session.view.seen())).toEqual([
    expect.objectContaining({ kind: "command", call: call!.id, status: "done" }),
  ])
  // agy went on past the call, so it was a job from there: its result comes before the holding message, the first run's answer.
  const seen = session.view.seen()
  const result = seen.find((entry) => entry.kind === "tool_result")!
  const [first] = runEnds(seen)
  const answer = seen.find((entry) => entry.id === (first as { answer?: number }).answer)!
  expect(transcript([answer])).toEqual([expect.stringMatching(/^assistant: I have started the command/)])
  expect(result.id).toBeLessThan(answer.id)
  expect(jobsOf(session.view)).toEqual([expect.objectContaining({ kind: "command", state: "done" })])
  // The wake run sent agy nothing.
  expect(agy.prompts()).toHaveLength(1)
})

test("job-stop, gemini-job: stopping a working agy job is refused, saying agy stops a conversation's jobs only all at once, and agy is sent no cancel, so the job works on", async () => {
  using agy = new FakeAgy("wake_command_cancelled")
  await using session = await conversationWith(agy)
  await session.submit(
    "Start `sleep 15; echo first-marker` and `sleep 45; echo concurrent-marker` independently. When the first finishes, run `sleep 30; echo second-marker`.",
  )
  await session.answer(true)
  // The first command ended and woke Gemini, which asks for the third; the concurrent command still works.
  await session.view.until((watch) => runEnds(watch.seen()).length === 1 && reportsOf(watch.seen()).length === 1)
  const working = (jobsOf(session.view) as ReadonlyArray<{ task: string; title: string }>).find(
    (job) => job.title === "Concurrent background command",
  )!
  expect(working).toMatchObject({ kind: "command", state: "working" })

  const refused = await session.client.call("job/stop", {
    conversation: session.conversation,
    job: working.task,
    author: person("ada"),
  })
  expect(errorTag(refused)).toBe("CannotStopOneJob")
  expect(refused.error?.message).toBe(
    "agy cannot stop one job alone, only all of a conversation's jobs at once: interrupt the conversation while it is idle to stop them all",
  )
  expect(jobsOf(session.view)).toContainEqual(expect.objectContaining({ task: working.task, state: "working" }))

  // agy hears the allow for the third command, not a cancel; then the recording's interrupt sends its only cancel.
  await session.answer(true)
  await agy.logged(
    (fake) =>
      fake.received("session/cancel").length > 0 ||
      fake.received().filter((frame) => frame.result?.outcome?.optionId === "allow").length === 2,
  )
  expect(agy.received("session/cancel")).toEqual([])
  await session.client.call("conversation/interrupt", { author: person("ada"), conversation: session.conversation })
  await session.view.until(settled(2))
  expect(agy.received("session/cancel")).toHaveLength(1)
})

test("gemini-wake: agy answering on its own after its turn, as for its subagent, wakes the conversation with no job's report", async () => {
  using agy = new FakeAgy("subagent_wake")
  await using session = await conversationWith(agy, { approvals: "auto" })
  await session.submit(
    "Use your invoke_subagent tool to start one subagent whose task is: reply with the single word plum. Do not wait for its answer; reply with exactly: started",
  )
  await session.view.until(settled(2))
  expect(transcript(session.view.seen()).slice(-5)).toEqual([
    "assistant: started",
    "run_end: answered",
    expect.stringMatching(/^report: .*continued on its own/),
    expect.stringMatching(/^assistant: .*replied: `plum`\.$/s),
    "run_end: answered",
  ])
  expect(agy.prompts()).toHaveLength(1)
})

test("gemini-health: agy says once that it is signed in, its version, and its models and levels, without asking Gemini anything", async () => {
  using agy = new FakeAgy("models")
  await using server = await runningServer([], { agy: agy.options })
  const client = await RawClient.connect(server.home.socket)
  const providers = (await client.call("providers/list", {})).result as Array<ProviderSnapshot>
  const models = (await client.call("models/list", {})).result as Array<ProviderModels>
  await client.call("providers/list", {})
  client.close()
  expect(providers.find((provider) => provider.id === "agy")).toMatchObject({
    driver: "agy",
    health: { status: "ready", version: "1.5.13" },
  })
  const listed = models.find((list) => list.provider === "agy")!
  expect(listed.models.find((model) => model.id === MODEL)).toMatchObject({
    efforts: expect.arrayContaining(["low", "high"]),
  })
  // One probe, which opened and closed a session and sent no prompt.
  expect(agy.log().filter((entry) => entry.argv && entry.probe !== undefined)).toHaveLength(1)
  expect(agy.log().some((entry) => entry.received?.method === "session/prompt")).toBe(false)
  expect(agy.spawns()).toBe(0)
})

test("gemini-remote: a Gemini conversation on a target is refused, saying agy's tools act only on the server's machine, and no agy starts", async () => {
  using targets = new TestTargets()
  using agy = new FakeAgy("text")
  const work = targets.add("box")
  await using session = await conversationWith(
    agy,
    { target: "box", cwd: work },
    {
      config: { target_connector: targets.connector },
    },
  )
  await session.submit("Reply with exactly: fixture text ok")
  await session.view.until(settled(1))
  expect(runEnds(session.view.seen())).toEqual([
    expect.objectContaining({
      outcome: "failed",
      message: expect.stringContaining("agy runs only on the server's machine"),
    }),
  ])
  expect(agy.spawns()).toBe(0)
})

test("gemini-interrupt: stopping a run while agy's command runs records the call as interrupted, and Gemini is told nothing more", async () => {
  using agy = new FakeAgy("interrupt_call")
  await using session = await conversationWith(agy)
  await session.submit("Run the shell command `sleep 3 && echo started && sleep 60`, then reply with exactly: slept")
  await session.answer(true)
  // agy runs the command once it hears the allow.
  await agy.logged((fake) => fake.received().some((frame) => frame.result?.outcome?.optionId === "allow"))
  await session.client.call("conversation/interrupt", { author: person("ada"), conversation: session.conversation })
  await session.view.until(settled(1))
  const [call] = calls(session.view.seen())
  expect(results(session.view.seen())).toEqual([
    { call: call!.id, text: "interrupted; it may or may not have taken effect", isError: true },
  ])
  expect(runEnds(session.view.seen())).toEqual([expect.objectContaining({ outcome: "interrupted" })])
  // Nothing of the cut-off call outlives the run as a job.
  expect(jobsOf(session.view)).toEqual([])

  await session.submit("Did your last command finish? Reply with exactly one word: finished or interrupted")
  await session.view.until(settled(2))
  expect(transcript(session.view.seen()).slice(-2)).toEqual(["assistant: interrupted", "run_end: answered"])
  expect(agy.prompts()).toHaveLength(2)
})

test("gemini-wake, gemini-interrupt: stopping a wake run cancels agy's turn and ends the run, and the next prompt is answered", async () => {
  using agy = new FakeAgy("wake_interrupted")
  await using session = await conversationWith(agy, { approvals: "auto" })
  await session.submit(
    "Run the shell command `sleep 15; echo wake-marker`. When it finishes, write a 600-word essay about rivers that mentions what it printed.",
  )
  // The wake run, once Gemini writes in it.
  await session.view.until(
    (watch) =>
      runEnds(watch.seen()).length === 1 &&
      transcript(watch.seen()).some((line) => line.startsWith("report: ")) &&
      (watch.view().docs["live"] as { generation?: object } | undefined)?.generation !== undefined,
  )
  await session.client.call("conversation/interrupt", { author: person("ada"), conversation: session.conversation })
  await session.view.until(settled(2))
  expect(runEnds(session.view.seen()).at(-1)).toMatchObject({ outcome: "interrupted" })
  await agy.logged((fake) => fake.received("session/cancel").length === 1)

  await session.submit("Reply with exactly: after the wake")
  await session.view.until(settled(3))
  expect(transcript(session.view.seen()).slice(-2)).toEqual(["assistant: after the wake", "run_end: answered"])
  expect(runEnds(session.view.seen())).toHaveLength(3)
})

test("gemini-wake, gemini-interrupt: stopping a wake during an agy command preserves jobs and lets the next prompt run", async () => {
  using agy = new FakeAgy("wake_command_cancelled")
  await using session = await conversationWith(agy)
  await session.submit(
    "Start `sleep 15; echo first-marker` and `sleep 45; echo concurrent-marker` independently. When the first finishes, run `sleep 30; echo second-marker`.",
  )
  await session.answer(true)
  await session.view.until((watch) => runEnds(watch.seen()).length === 1 && reportsOf(watch.seen()).length === 1)
  await session.answer(true)
  await agy.logged(
    (fake) => fake.received().filter((frame) => frame.result?.outcome?.optionId === "allow").length === 2,
  )

  await session.client.call("conversation/interrupt", { author: person("ada"), conversation: session.conversation })
  await session.view.until(settled(2))
  await agy.logged((fake) => fake.received().some((frame) => frame.id === "late-permission"))
  expect(agy.received().find((frame) => frame.id === "late-permission")?.result).toEqual({
    outcome: { outcome: "cancelled" },
  })

  await session.submit("Reply with exactly: recovered")
  await session.view.until(settled(3))
  const entries = session.view.seen()
  expect(runEnds(entries).map((end) => end.outcome)).toEqual(["answered", "interrupted", "answered"])
  expect(reportsOf(entries)).toEqual([
    expect.objectContaining({ title: "sleep 15; echo first-marker", status: "done" }),
    expect.objectContaining({ title: "Concurrent background command", status: "done" }),
  ])
  const announced = calls(entries)
  expect(announced).toHaveLength(3)
  expect(results(entries).at(-1)).toEqual({
    call: announced[2]!.id,
    text: "interrupted; it may or may not have taken effect",
    isError: true,
  })
  expect(transcript(entries).slice(-2)).toEqual(["assistant: recovered", "run_end: answered"])
})

test("gemini-health, provider-signed-out, signin-signed-out-end: a signed-out agy is listed as signed out with its pasted-code sign-in, and a run on it ends saying its account is signed out", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using session = await conversationWith(agy)
  const providers = (await session.client.call("providers/list", {})).result as Array<ProviderSnapshot>
  expect(providers.find((provider) => provider.id === "agy")).toMatchObject({
    signIn: ["paste_code"],
    health: { status: "signed_out", message: "not signed in to agy" },
  })

  await session.submit("Reply with exactly: hello")
  await session.view.until(settled(1))
  expect(runEnds(session.view.seen())).toEqual([
    { outcome: "failed", message: "agy is not signed in; sign in to agy again", reason: "signed_out", provider: "agy" },
  ])
  expect(agy.prompts()).toEqual([])
})

test("signin-paste-code: agy signs in by its own sign-in, with no terminal: the link it prints is shown, the code a person pastes reaches it, and agy is then ready", async () => {
  using agy = new FakeAgy("text", ["models_signed_out", "models"])
  await using server = await runningServer([], { agy: agy.options })
  const client = await RawClient.connect(server.home.socket)
  const health = async () =>
    ((await client.call("providers/list", {})).result as Array<ProviderSnapshot>).find((p) => p.id === "agy")!.health
  expect((await health()).status).toBe("signed_out")
  const auth = client.watch<AuthState>("auth/watch")
  const { flow } = (await client.call("auth/start", { provider: "agy" })).result as AuthState
  await auth.until((states) => states.some((state) => state.flow === flow && state.phase === "waiting"))
  const waiting = auth.items.find((state) => state.phase === "waiting")!
  expect(waiting.interaction).toEqual({
    _tag: "paste_code",
    url: expect.stringMatching(/^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?.*state=<state>$/),
  })

  const answer = { provider: "agy", flow, response: { _tag: "code", text: "  4/0Ab-pasted-code \n" } }
  expect((await client.call("auth/respond", answer)).result).toEqual({ accepted: true })
  await auth.until((states) => states.at(-1)?.phase === "succeeded")
  // agy ran headless, so it asked for the code instead of opening a browser here, and got it as pasted.
  expect(agy.logins()).toEqual([
    { argv: ["acp", "--login"], sshConnection: expect.any(String), pasted: ["4/0Ab-pasted-code"] },
  ])
  expect((await health()).status).toBe("ready")
  client.close()
})

test("signin-not-installed: a sign-in to an agy that is not on the machine is refused, saying it is not there, and starts no flow", async () => {
  await using server = await runningServer([], { agy: { executable: "/tmp/sigma-no-agy-here" } })
  const client = await RawClient.connect(server.home.socket)
  const started = await client.call("auth/start", { provider: "agy" })
  expect(errorTag(started)).toBe("CannotSignIn")
  expect(started.error!.message).toBe("there is no agy at /tmp/sigma-no-agy-here")
  const auth = client.watch<AuthState>("auth/watch")
  await auth.until(() => true)
  expect(auth.items).toEqual([])
  client.close()
})
