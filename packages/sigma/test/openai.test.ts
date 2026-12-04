// ChatGPT: a real server in process, driven as a raw JSON-RPC client over its
// socket, with ChatGPT played by the fake OpenAI server replaying the recorded exchanges in `fixtures/openai`.
import { expect, setDefaultTimeout, test } from "bun:test"
import { type EntryRecord, RUN_END_KIND } from "@sigma/protocol"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { HomeConfig } from "../src/config.ts"
import type { Home } from "../src/home.ts"
import { TestTargets } from "./support/targets.ts"
import { FakeClaude } from "./support/claude.ts"
import type { ClaudeProcessSettings } from "@sigma/claude"
import {
  accessToken,
  CLIENT,
  EMAIL,
  FakeCredentialCommand,
  FakeOpenAi,
  matches,
  personalSkills,
  SHIPPED_MODEL,
  signIn,
} from "./support/openai.ts"
import { DEADLINE, deadline, errorTag, RawClient, TEST_TIMEOUT } from "./support/raw.ts"
import {
  person,
  runEnds,
  runningServer,
  settled,
  submit,
  transcript,
  type ViewWatch,
  watchView,
  tempHome,
} from "./support/server.ts"
import { png } from "./support/png.ts"
import { ECHO_TOOL, FakeMcpServer, WAIT_TOOL } from "./support/mcp.ts"
import { imageDimensions } from "@sigma/tools"

setDefaultTimeout(TEST_TIMEOUT)

// sigma's tools are named in lower case; the recordings were made when they were capitalized.
const TOOL_NAMES = { Bash: "bash" }
// The model the recordings were made on, which takes sigma's tools directly.
const RECORDED_MODEL = "gpt-5.5"

const conversationWith = async (
  fake: FakeOpenAi,
  options: {
    approvals?: "ask" | "auto"
    signedIn?: boolean
    model?: string
    effort?: string
    instructions?: string
    home?: Home
    cwd?: (home: string) => string
    target?: string
    config?: HomeConfig
    claude?: ClaudeProcessSettings
    /** Registered as `fake` before the conversation starts with it. */
    mcp?: FakeMcpServer
  } = {},
) => {
  const server = await runningServer([], {
    openai: fake.options(),
    ...(options.claude === undefined ? {} : { claude: options.claude }),
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.config === undefined ? {} : { config: options.config }),
  })
  if (options.signedIn ?? true) await signIn(server.home)
  const client = await RawClient.connect(server.home.socket)
  if (options.mcp !== undefined) {
    const registered = client.watch("mcp/register", { name: "fake", url: options.mcp.url })
    await registered.until((items) => items.length > 0)
  }
  const started = await client.call("conversation/start", {
    author: person("ada"),
    cwd: options.cwd?.(server.home.dir) ?? server.home.dir,
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    ...(options.target === undefined ? {} : { target: options.target }),
    provider: "openai",
    approvals: options.approvals ?? "auto",
    model: options.model ?? RECORDED_MODEL,
    ...(options.effort === undefined ? {} : { effort: options.effort }),
    ...(options.mcp === undefined ? {} : { mcpServers: [{ name: "fake", description: "Echoes text" }] }),
  })
  const conversation = started.result.conversation as string
  const view = watchView(client, conversation)
  await view.until(() => true)
  return {
    server,
    client,
    conversation,
    view,
    submit: (text: string) => submit(client, conversation, text),
    said: () => transcript(view.seen()),
    [Symbol.asyncDispose]: async () => {
      client.close()
      await server[Symbol.asyncDispose]()
      if (options.home !== undefined) rmSync(options.home.dir, { recursive: true, force: true })
    },
  }
}

const expectRequests = (fake: FakeOpenAi, expected: ReadonlyArray<unknown>) => {
  const sent = fake.responses().map((request) => JSON.parse(request.body))
  expect(sent).toHaveLength(expected.length)
  sent.forEach((body, i) => {
    if (!matches(body, expected[i])) expect(body).toEqual(expected[i])
  })
}

type Approvals = { requests: Record<string, { tool: string }> }
const approvalsOf = (watch: ViewWatch) => watch.view().docs["sigma.approvals"] as Approvals | undefined
const pending = (watch: ViewWatch) => Object.keys(approvalsOf(watch)?.requests ?? {})

const calls = (entries: ReadonlyArray<EntryRecord>) =>
  entries.flatMap((entry) =>
    entry.kind === "pi.assistant"
      ? ((entry.model?.[0] as { content: Array<any> }).content ?? []).filter((block) => block.type === "toolCall")
      : [],
  )

test("openai-answer, telemetry-identity: a ChatGPT answer is committed, asked for at the Responses API with the person's own token and the conversation's cache key", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("text_answer")
  await using session = await conversationWith(fake)
  await session.submit("hello")
  await session.view.until(settled(1))
  expectRequests(fake, expected)
  expect(session.said()).toEqual(["user: hello", "assistant: Hello there", "run_end: answered"])
  const [request] = fake.responses()
  expect(request!.headers.get("authorization")).toBe(`Bearer ${accessToken("first")}`)
  const body = JSON.parse(request!.body)
  expect(body.prompt_cache_key).toEqual(expect.any(String))
  expect(body.instructions).toStartWith("You are Sigma")
})

test("openai-answer: a recorded ChatGPT exchange replays into the same answer", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("recorded_text_answer")
  await using session = await conversationWith(fake)
  await session.submit("what does `echo hi` print?")
  await session.view.until(settled(1))
  expectRequests(fake, expected)
  expect(session.said()).toEqual([
    "user: what does `echo hi` print?",
    "assistant: `echo hi` prints:\n\n```text\nhi\n```",
    "run_end: answered",
  ])
})

test("openai-tools: sigma offers its tools, runs the call the model asks for and sends back the result", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("tool_call", TOOL_NAMES)
  await using session = await conversationWith(fake)
  await session.submit("what does echo say?")
  await session.view.until(settled(1))
  expectRequests(fake, expected)
  expect(session.said()).toEqual([
    "user: what does echo say?",
    "assistant: Let me look.",
    "assistant: It printed hi.",
    "run_end: answered",
  ])
  expect(calls(session.view.seen())).toEqual([
    expect.objectContaining({ id: "call_1", name: "bash", arguments: { command: "echo hi" } }),
  ])
  const tools = JSON.parse(fake.responses()[0]!.body).tools
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual(
    expect.arrayContaining(["read", "write", "edit", "bash", "grep", "glob", "start_worker", "wait_worker"]),
  )
  expect(tools.find((tool: { name: string }) => tool.name === "bash")).toMatchObject({
    type: "function",
    strict: false,
    parameters: { type: "object", required: ["command"] },
  })
})

test("openai-tools, telemetry-identity: a call the person denies reaches the model as denied, and the answer names who gave it", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("tool_denied", TOOL_NAMES)
  await using session = await conversationWith(fake, { approvals: "ask" })
  await session.submit("what does echo say?")
  await session.view.until((watch) => pending(watch).length > 0)
  const [approval] = pending(session.view)
  await session.client.call("approval/resolve", {
    conversation: session.conversation,
    approval,
    author: person("ada"),
    allow: false,
  })
  await session.view.until(settled(1))
  // The recording's result is an earlier version's wording; the harness words a denial its own way.
  const denied = (expected[1] as { input: Array<{ output?: string }> }).input[3]!
  denied.output = "<harness>\n[error] denied by ada: the person did not allow this call\n</harness>"
  expectRequests(fake, expected)
  expect(session.said().at(-2)).toBe("assistant: I was not allowed to run it.")
  const answer = session.view.seen().find((entry) => entry.kind === "sigma.approval")
  expect(answer?.data).toMatchObject({ approval, author: person("ada"), allow: false })
})

test("steer-openai: a steer sent while calls run reaches the model after all of them, before its next answer", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("steer_after_parallel_calls", TOOL_NAMES)
  await using session = await conversationWith(fake, { approvals: "ask" })
  await session.submit("echo one and two")
  const allow = async (approval: string) =>
    session.client.call("approval/resolve", {
      conversation: session.conversation,
      approval,
      author: person("ada"),
      allow: true,
    })
  await session.view.until((watch) => pending(watch).length > 0)
  const [first] = pending(session.view)
  await allow(first!)
  await submit(session.client, session.conversation, "and three", undefined, person("ada"), true)
  await session.view.until((watch) => pending(watch).some((approval) => approval !== first))
  await allow(pending(session.view).find((approval) => approval !== first)!)
  await session.view.until(settled(1))
  // The recording sends each call's output after its call; the harness sends a step's calls, then their outputs.
  const input = (expected[1] as { input: Array<{ type: string }> }).input
  input.splice(1, 4, input[1]!, input[3]!, input[2]!, input[4]!)
  expectRequests(fake, expected)
  expect(session.said().at(-2)).toBe("assistant: One, two, and three.")
})

test("openai-refresh: a turned-down token is refreshed once, saved, and used from then on", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("refresh")
  fake.issueTokens("second", 3600)
  await using session = await conversationWith(fake)
  await session.submit("hello")
  await session.view.until(settled(1))
  await session.submit("again")
  await session.view.until(settled(2))
  expectRequests(fake, expected)
  const refreshes = fake.received.filter((request) => request.path === "/api/accounts/oauth/token")
  expect(refreshes).toHaveLength(1)
  expect(Object.fromEntries(new URLSearchParams(refreshes[0]!.body))).toEqual({
    grant_type: "refresh_token",
    client_id: CLIENT,
    refresh_token: "first-refresh",
    resource: "https://api.openai.com/v1",
  })
  expect(fake.responses().map((request) => request.headers.get("authorization"))).toEqual([
    `Bearer ${accessToken("first")}`,
    `Bearer ${accessToken("second")}`,
    `Bearer ${accessToken("second")}`,
  ])
  const saved = JSON.parse(readFileSync(join(session.server.home.dir, "auth", "openai.json"), "utf8"))
  expect(saved).toMatchObject({ access_token: accessToken("second"), refresh_token: "second-refresh" })
})

test("serve-read-only: a read-only server lists ChatGPT's saved models without asking ChatGPT, so an expired sign-in is left as it was", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("second", 3600)
  const home = tempHome()
  try {
    await signIn(home, "first", Date.now() - 1000)
    const authPath = join(home.dir, "auth", "openai.json")
    const before = readFileSync(authPath, "utf8")
    await using server = await runningServer([], { home, openai: fake.options(), readOnly: true })
    const client = await RawClient.connect(server.home.socket)
    const listed = await client.call("models/list", { refresh: true })
    expect(listed.error).toBe(undefined)
    expect(fake.received).toEqual([])
    expect(readFileSync(authPath, "utf8")).toBe(before)
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})

test("openai-failed: a cut stream, a reached usage limit and an empty error each end the run with the reason", async () => {
  for (const [fixture, message, kept] of [
    ["stream_cut", "the response stream ended before the response finished", "Hel"],
    ["usage_limit", "You have hit your ChatGPT usage limit (plus plan).", ""],
    ["empty_400", "ChatGPT answered 400 with an empty body", ""],
  ] as const) {
    await using fake = new FakeOpenAi()
    fake.play(fixture)
    await using session = await conversationWith(fake)
    await session.submit("hello")
    await session.view.until(settled(1))
    expect(fake.responses()).toHaveLength(1)
    expect(session.said()).toEqual(["user: hello", `assistant: ${kept} [error]`, `run_end: failed (${message})`])
  }
})

test("openai-failed, run-error-classes: a response that failed on ChatGPT's side is tried again, and the next answer is the run's", async () => {
  await using fake = new FakeOpenAi()
  fake.play("response_failed")
  fake.play("text_answer")
  await using session = await conversationWith(fake)
  await session.submit("hello")
  // The harness waits its first backoff, 2 s, before trying again.
  await session.view.until(settled(1))
  expect(fake.responses()).toHaveLength(2)
  expect(session.said()).toEqual(["user: hello", "assistant:  [error]", "assistant: Hello there", "run_end: answered"])
  const failed = session.view.seen().find((entry) => entry.kind === "pi.assistant")!.model![0] as {
    errorMessage: string
  }
  expect(failed.errorMessage).toBe("the response failed (server_error): The model crashed.")
})

test("openai-signed-out, provider-signed-out: a conversation with ChatGPT before signing in says how to fix it", async () => {
  await using fake = new FakeOpenAi()
  await using session = await conversationWith(fake, { signedIn: false, model: SHIPPED_MODEL })
  await session.submit("hello")
  await session.view.until(settled(1))
  expect(fake.responses()).toHaveLength(0)
  expect(session.said().at(-1)).toContain("not signed in to ChatGPT")
})

test("interrupt-wire: a ChatGPT answer streams live, and interrupting it closes the request and keeps what was said", async () => {
  await using fake = new FakeOpenAi()
  fake.reply({
    events: [
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_text.delta", delta: "Thinking about" },
    ],
    hold: true,
  })
  await using session = await conversationWith(fake)
  await session.submit("hello")
  await session.view.until((watch) => JSON.stringify(watch.view().docs["pi.live"] ?? {}).includes("Thinking about"))
  await session.client.call("conversation/interrupt", { author: person("ada"), conversation: session.conversation })
  await session.view.until(settled(1))
  await deadline(fake.heldStreamAbandoned, DEADLINE, "the request closed")
  expect(session.said()).toEqual([
    "user: hello",
    "assistant: Thinking about [aborted]",
    "run_end: interrupted (aborted)",
  ])
})

test("openai-answer: an answer whose CRLF event separators arrive split across reads is read whole", async () => {
  await using fake = new FakeOpenAi()
  fake.reply({
    events: [
      { type: "response.created", response: { id: "resp_1" } },
      {
        type: "response.output_item.done",
        item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Split but whole" }] },
      },
      { type: "response.completed", response: { id: "resp_1" } },
    ],
    crlfSplit: true,
  })
  await using session = await conversationWith(fake)
  await session.submit("hello")
  await session.view.until(settled(1))
  expect(session.said()).toEqual(["user: hello", "assistant: Split but whole", "run_end: answered"])
})

test("openai-model: the conversation's model and effort reach ChatGPT", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using session = await conversationWith(fake, { model: "gpt-6-luna", effort: "high" })
  await session.submit("hello")
  await session.view.until(settled(1))
  expect(JSON.parse(fake.responses()[0]!.body)).toMatchObject({ model: "gpt-6-luna", reasoning: { effort: "high" } })
})

type Sent = { instructions: string; tools: unknown; prompt_cache_key: string; input: Array<unknown> }
const sentBodies = (fake: FakeOpenAi): Array<Sent> => fake.responses().map((request) => JSON.parse(request.body))

/** What keeps ChatGPT's prompt cache: `later` repeats `earlier`'s front, so the provider reads it from the cache. */
const expectCacheKept = (earlier: Sent, later: Sent) => {
  expect(later.prompt_cache_key).toBe(earlier.prompt_cache_key)
  expect(later.instructions).toBe(earlier.instructions)
  expect(later.tools).toEqual(earlier.tools)
  expect(later.input.length).toBeGreaterThan(earlier.input.length)
  expect(later.input.slice(0, earlier.input.length)).toEqual(earlier.input)
}

test("cache-turns: each ChatGPT request of a conversation, within a run and across runs, repeats the one before it and adds to its end", async () => {
  await using fake = new FakeOpenAi()
  fake.play("tool_call", TOOL_NAMES)
  fake.play("text_answer")
  await using session = await conversationWith(fake)
  await session.submit("what does echo say?")
  await session.view.until(settled(1))
  await session.submit("hello")
  await session.view.until(settled(2))
  const [first, second, third] = sentBodies(fake)
  expect(sentBodies(fake)).toHaveLength(3)
  expectCacheKept(first!, second!)
  expectCacheKept(second!, third!)
})

test("mcp-openai, cache-mcp: ChatGPT is told of a server's namespace and its always-loaded tool from the first request, and every request keeps the instructions and tools it started with", async () => {
  using mcp = new FakeMcpServer([ECHO_TOOL, WAIT_TOOL])
  await using fake = new FakeOpenAi()
  const expected = fake.play("mcp_code_mode")
  fake.play("text_answer")
  await using session = await conversationWith(fake, { model: "gpt-6.1-sol", mcp })
  await session.submit("what does echo say?")
  await session.view.until(settled(1))
  await session.submit("hello")
  await session.view.until(settled(2))
  expectRequests(fake, [...expected, "<any>"])
  const [first, second, third] = sentBodies(fake)
  // The namespace, with the description the conversation started with, and the always-loaded tool's declaration with
  // the type its outputSchema gives; the deferred tool is found with searchTools().
  expect(first!.instructions).toContain("## mcp__fake (some tools not listed)\nEchoes text")
  expect(first!.instructions).toContain("mcp__fake__echo")
  expect(first!.instructions).toContain("echoed: string")
  expect(first!.instructions).not.toContain("mcp__fake__wait")
  expectCacheKept(first!, second!)
  expectCacheKept(second!, third!)
  const output = (second!.input as Array<{ type: string; output?: string }>).find(
    (item) => item.type === "custom_tool_call_output",
  )?.output
  expect(output).toMatch(/Output:\n\nhi$/)
  expect(mcp.calls().map((call) => call.body.params)).toEqual([{ name: "echo", arguments: { text: "hi" } }])
})

test("cache-instructions-change, section-deltas: an AGENTS.md changed between two prompts reaches ChatGPT after the history, and the request keeps the instructions it started with", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  fake.play("text_answer")
  await using session = await conversationWith(fake, {
    cwd: (home) => {
      write(join(home, "AGENTS.md"), "Answer in English.")
      return home
    },
  })
  await session.submit("hello")
  await session.view.until(settled(1))
  write(join(session.server.home.dir, "AGENTS.md"), "Answer in French.")
  await session.submit("again")
  await session.view.until(settled(2))
  const [first, second] = sentBodies(fake)
  expect(sentBodies(fake)).toHaveLength(2)
  expect(first!.instructions).toContain("Answer in English.")
  expectCacheKept(first!, second!)
  const added = second!.input.slice(first!.input.length) as Array<any>
  expect(added.slice(0, 2)).toEqual([
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello there" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "again" }] },
  ])
  expect(added).toHaveLength(3)
  expect(added[2].role).toBe("developer")
  const update: string = added[2].content[0].text
  expect(update).toStartWith('Updated system prompt section "workspace":\n\n')
  expect(update).toContain("Answer in French.")
  expect(update).not.toContain("Answer in English.")
})

test("cache-fresh-worker: a worker started without its parent's history keeps its own requests' front, under a cache key of its own", async () => {
  await using fake = new FakeOpenAi()
  fake.play("fresh_subagent_tool_call")
  await using session = await conversationWith(fake)
  await session.submit("Ask a scout what echo prints.")
  await session.view.until(settled(1), DEADLINE)
  const [parent, child, childAgain, parentAgain] = sentBodies(fake)
  expect(sentBodies(fake)).toHaveLength(4)
  expect(child!.input).toHaveLength(1)
  expectCacheKept(child!, childAgain!)
  expect(child!.prompt_cache_key).not.toBe(parent!.prompt_cache_key)
  expectCacheKept(parent!, parentAgain!)
  expect(session.said().at(-2)).toBe("assistant: The scout says echo prints hi.")
})

test("cache-conversation-fork: a start_worker fork and a conversation/fork send their parent's cache key and session, and a fresh subagent its own", async () => {
  await using fake = new FakeOpenAi()
  fake.play("subagent")
  fake.play("fresh_subagent_tool_call")
  await using session = await conversationWith(fake)
  await session.submit("Ask a scout where the gnome lives.")
  await session.view.until(settled(1), DEADLINE)
  const at = session.view.seen().find((entry) => entry.kind === RUN_END_KIND)!.id
  const forked = await session.client.call("conversation/fork", {
    author: person("ada"),
    conversation: session.conversation,
    at,
  })
  const fork = forked.result.conversation as string
  const forkView = watchView(session.client, fork)
  await forkView.until(() => true)
  const before = runEnds(forkView.seen()).length
  await submit(session.client, fork, "Ask a scout what echo prints.")
  await forkView.until(settled(before + 1), DEADLINE)
  // The parent's first request, its start_worker fork's, the fork's three, then conversation/fork's four: its own, its
  // fresh subagent's two, and its own again.
  const sent = fake.responses()
  expect(sent).toHaveLength(7)
  const keys = sent.map((request) => {
    const body = JSON.parse(request.body) as Sent
    return body.prompt_cache_key
  })
  const [parent, spawned, , forkFirst, fresh] = keys
  expect(spawned).toBe(parent)
  expect(forkFirst).toBe(parent)
  expect(fresh).not.toBe(parent)
})

test("cache-fork-worker: a forked worker of a type sends its parent's cache key, instructions and tools, and gets its notice and type after the inherited history", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("forked_subagent_of_a_type")
  await using session = await conversationWith(fake, {
    instructions: "Report with attn when done.",
    cwd: (home) => {
      write(
        join(home, "claude", "agents", "reviewer.md"),
        "---\nname: reviewer\ndescription: Reviews diffs\n---\nBe strict about tests.",
      )
      return home
    },
  })
  await session.submit("Get the diff reviewed.")
  await session.view.until(settled(1), DEADLINE)
  expectRequests(fake, expected)
  const [parent, child] = sentBodies(fake)
  expectCacheKept(parent!, child!)
  expect(child!.input.at(-1)).toEqual({
    type: "message",
    role: "developer",
    content: [
      {
        type: "input_text",
        text: 'Updated system prompt section "instructions":\n\n<instructions>\nReport with attn when done.\n\nYour task name is /root/review. You are a worker; your final answer goes to /root.\n\n# You are a reviewer agent\n\nBe strict about tests.\n</instructions>',
      },
    ],
  })
  expect(session.said().slice(-2)).toEqual(["assistant: The reviewer approves.", "run_end: answered"])
})

test("worker-fork: a started agent's last answer reaches the parent", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("subagent")
  await using session = await conversationWith(fake)
  await session.submit("Ask a scout where the gnome lives.")
  await session.view.until(settled(1), DEADLINE)
  expectRequests(fake, expected)
  const [, , parentAgain] = fake.responses().map((request) => JSON.parse(request.body))
  expect(JSON.stringify(parentAgain.input)).toContain("Under the floor.")
  expect(session.said().at(-2)).toBe("assistant: The scout says: under the floor.")
})

test("compaction-overflow, models-overflow: ChatGPT's context-window error compacts the conversation, and the request goes again", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("context_overflow")
  await using session = await conversationWith(fake, { model: "gpt-6-luna" })
  await session.submit("hello")
  await session.view.until(settled(1))
  // Past the 20,000 tokens a compaction keeps, so the first exchange is what a summary replaces.
  const long = "the quick brown fox jumps over the lazy dog\n".repeat(2500)
  await session.submit(long)
  await session.view.until(settled(2))
  await session.submit("again")
  await session.view.until(settled(3))
  expectRequests(fake, expected)

  const said = session.said()
  expect(said.slice(-3)).toEqual(["assistant:  [error]", "assistant: Again, hello.", "run_end: answered"])
  const failed = session.view
    .seen()
    .flatMap((entry) => (entry.kind === "pi.assistant" ? [entry.model![0] as { errorMessage?: string }] : []))
    .find((message) => message.errorMessage !== undefined)
  expect(failed?.errorMessage).toBe(
    "the response failed (context_length_exceeded): Your input exceeds the context window of this model. Please adjust your input and try again.",
  )
  const [, , , summary, retried] = fake.responses().map((request) => JSON.parse(request.body))
  expect(JSON.stringify(summary.input)).toContain("hello")
  const retriedText = JSON.stringify(retried.input)
  expect(retriedText).toContain("The person said hello and was greeted.")
  expect(retriedText).not.toContain("Hello there")
  expect(retried.input.at(-1)).toEqual({
    type: "message",
    role: "user",
    content: [{ type: "input_text", text: "again" }],
  })
})

test("compaction-overflow, signin-signed-out-end: a compaction ChatGPT turns away because the sign-in expired ends the run saying the account is signed out", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("context_overflow_signed_out")
  await using session = await conversationWith(fake, { model: "gpt-6-luna" })
  await session.submit("hello")
  await session.view.until(settled(1))
  await session.submit("the quick brown fox jumps over the lazy dog\n".repeat(2500))
  await session.view.until(settled(2))
  await session.submit("again")
  await session.view.until(settled(3))
  expectRequests(fake, expected)
  const expired = "the ChatGPT sign-in expired; sign in again (token refresh failed (400: invalid_grant))"
  expect(runEnds(session.view.seen()).at(-1)).toMatchObject({
    outcome: "failed",
    reason: "signed_out",
    provider: "openai",
  })
  expect(runEnds(session.view.seen()).at(-1)!.message).toContain(expired)
})

const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}

/** A repository under `home` with AGENTS.md files and skills at several levels; answers the folder to work in. */
const project = (home: string) => {
  const repo = join(home, "repo")
  mkdirSync(join(repo, ".git"), { recursive: true })
  write(join(home, "AGENTS.md"), "Home rules.")
  write(join(repo, "AGENTS.md"), "Repo rules.")
  write(join(repo, "app", "AGENTS.md"), "App rules.")
  write(join(repo, "app", "AGENTS.override.md"), "App override rules.")
  write(
    join(repo, ".agents", "skills", "review", "SKILL.md"),
    "---\nname: review\ndescription: Review a diff\n---\nLook hard.",
  )
  write(
    join(repo, "app", ".claude", "skills", "review", "SKILL.md"),
    "---\nname: review\ndescription: Nearer review\n---\nLook nearer.",
  )
  write(join(repo, ".claude", "skills", "plain", "SKILL.md"), "No frontmatter.")
  write(join(home, "skills", "ship", "SKILL.md"), "---\nname: ship\ndescription: >\n  Ship it\n  carefully\n---\nShip.")
  write(
    join(personalSkills(home), "workflow", "SKILL.md"),
    "---\nname: workflow\ndescription: The person's workflow\n---\n",
  )
  write(join(personalSkills(home), "ship", "SKILL.md"), "---\nname: ship\ndescription: The person's ship\n---\n")
  return join(repo, "app")
}

const instructionsOf = (fake: FakeOpenAi, request: number): string =>
  JSON.parse(fake.responses()[request]!.body).instructions

test("openai-instructions, agents-md, skills-found, skills-nearest, skills-frontmatter: ChatGPT is told its working directory, the AGENTS.md files from home down to it, and the skills it can use, the person's ~/.agents/skills last", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  fake.play("text_answer")
  await using session = await conversationWith(fake, { cwd: project })
  await session.submit("hello")
  await session.view.until(settled(1))

  const home = session.server.home.dir
  const app = join(home, "repo", "app")
  const skills = (review: string) =>
    [
      "# Skills",
      "",
      "A skill is a folder of instructions for one kind of task, in a `SKILL.md` file. When a task matches a skill's description, `read` its `SKILL.md` before you start, and follow it. When a message names a skill with `/name` or `$name`, the skill's `SKILL.md` comes with the message; follow it. Relative paths in a skill are relative to its folder.",
      "",
      `- plain:  (file: ${join(home, "repo", ".claude", "skills", "plain", "SKILL.md")})`,
      review,
      `- ship: Ship it carefully (file: ${join(home, "skills", "ship", "SKILL.md")})`,
      `- workflow: The person's workflow (file: ${join(personalSkills(home), "workflow", "SKILL.md")})`,
    ].join("\n")
  expect(instructionsOf(fake, 0)).toEndWith(
    [
      "",
      `The working directory is ${app}.`,
      `# AGENTS.md instructions from ${join(home, "AGENTS.md")}\n\nHome rules.`,
      `# AGENTS.md instructions from ${join(home, "repo", "AGENTS.md")}\n\nRepo rules.`,
      `# AGENTS.md instructions from ${join(app, "AGENTS.override.md")}\n\nApp override rules.`,
      skills(`- review: Nearer review (file: ${join(app, ".claude", "skills", "review", "SKILL.md")})`),
    ].join("\n\n"),
  )

  // What the folders hold is read again for each request, and a change reaches ChatGPT after the history.
  rmSync(join(app, ".claude"), { recursive: true })
  write(join(home, "repo", "AGENTS.md"), "New repo rules.")
  await session.submit("again")
  await session.view.until(settled(2))
  expect(instructionsOf(fake, 1)).toBe(instructionsOf(fake, 0))
  const update = (JSON.parse(fake.responses()[1]!.body).input as Array<any>).at(-1)
  expect(update.role).toBe("developer")
  const again: string = update.content[0].text
  expect(again).toStartWith('Updated system prompt section "workspace":\n\n')
  expect(again).toContain("\n\nNew repo rules.\n")
  expect(again).not.toContain("\n\nRepo rules.\n")
  expect(again).toEndWith(
    skills(`- review: Review a diff (file: ${join(home, "repo", ".agents", "skills", "review", "SKILL.md")})`),
  )
})

test("agents-md: a folder with only a CLAUDE.md gives its rules, and one with an AGENTS.md gives only that", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using session = await conversationWith(fake, {
    cwd: (home) => {
      const repo = join(home, "repo")
      mkdirSync(join(repo, ".git"), { recursive: true })
      write(join(repo, "CLAUDE.md"), "Claude rules.")
      write(join(repo, "app", "AGENTS.md"), "App rules.")
      write(join(repo, "app", "CLAUDE.md"), "Shadowed rules.")
      return join(repo, "app")
    },
  })
  await session.submit("hello")
  await session.view.until(settled(1))
  const repo = join(session.server.home.dir, "repo")
  const instructions = instructionsOf(fake, 0)
  expect(instructions).toContain(`# AGENTS.md instructions from ${join(repo, "CLAUDE.md")}\n\nClaude rules.`)
  expect(instructions).toContain(`# AGENTS.md instructions from ${join(repo, "app", "AGENTS.md")}\n\nApp rules.`)
  expect(instructions).not.toContain("Shadowed rules.")
})

test("target-start, agents-md, skills-found: a remote conversation is told the AGENTS.md files and skills its target has at its path, never the home's there", async () => {
  using targets = new TestTargets()
  targets.add("box")
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using session = await conversationWith(fake, {
    target: "box",
    config: { target_connector: targets.connector },
    cwd: (home) => {
      // The home has one repository at this path, and the target another.
      project(home)
      const there = join(targets.work("box"), "repo")
      mkdirSync(join(there, ".git"), { recursive: true })
      write(join(there, "AGENTS.md"), "Target rules.")
      write(join(there, ".agents", "skills", "deploy", "SKILL.md"), "---\ndescription: Deploy it\n---\n")
      targets.map("box", join(home, "repo"), there)
      return join(home, "repo")
    },
  })
  await session.submit("hello")
  await session.view.until(settled(1))
  const home = session.server.home.dir
  const repo = join(home, "repo")
  expect(instructionsOf(fake, 0)).toEndWith(
    [
      "",
      `The working directory is ${repo}.`,
      `# AGENTS.md instructions from ${join(home, "AGENTS.md")}\n\nHome rules.`,
      `# AGENTS.md instructions from ${join(repo, "AGENTS.md")}\n\nTarget rules.`,
      [
        "# Skills",
        "",
        "A skill is a folder of instructions for one kind of task, in a `SKILL.md` file. When a task matches a skill's description, `read` its `SKILL.md` before you start, and follow it. When a message names a skill with `/name` or `$name`, the skill's `SKILL.md` comes with the message; follow it. Relative paths in a skill are relative to its folder.",
        "",
        `- deploy: Deploy it (file: ${join(repo, ".agents", "skills", "deploy", "SKILL.md")})`,
      ].join("\n"),
    ].join("\n\n"),
  )
  const skills = (await session.client.call("skills/list", { conversation: session.conversation })).result
  expect(skills.map((skill: { name: string }) => skill.name)).toEqual(["deploy"])
})

test("target-lost, skills-attach: an unavailable target refuses a named skill and still accepts literal shell substitution", async () => {
  using targets = new TestTargets()
  const work = targets.add("box")
  write(join(work, ".agents", "skills", "deploy", "SKILL.md"), "---\ndescription: Deploy it\n---\nShip it.\n")
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  fake.play("text_answer")
  const home = tempHome()
  try {
    const serve = () =>
      runningServer([], { home, openai: fake.options(), config: { target_connector: targets.connector } })
    let conversation: string
    {
      await using server = await serve()
      await signIn(home)
      const client = await RawClient.connect(server.home.socket)
      const started = await client.call("conversation/start", {
        author: person("ada"),
        cwd: work,
        target: "box",
        provider: "openai",
        approvals: "auto",
        model: RECORDED_MODEL,
      })
      conversation = started.result.conversation as string
      const view = watchView(client, conversation)
      await submit(client, conversation, "/deploy now")
      await view.until(settled(1))
      client.close()
    }
    // The target is gone by the time the next server reaches for it: the connector no longer knows it.
    rmSync(join(targets.root, "box", "instance"))
    await using server = await serve()
    const client = await RawClient.connect(server.home.socket)
    const refused = await submit(client, conversation, "/deploy again")
    expect(errorTag(refused)).toBe("TargetUnavailable")
    expect(JSON.stringify(refused.error)).toContain("target box unavailable: connector exited 3: no target named box")
    const view = watchView(client, conversation)
    await view.until(() => true)
    const users = view.seen().filter((entry) => entry.kind === "sigma.user")
    expect(
      users.map((entry) => (entry.data as { skills?: Array<{ name: string }> }).skills?.map((skill) => skill.name)),
    ).toEqual([["deploy"]])

    const literal = "Why does shell substitution use $(...) here?"
    expect((await submit(client, conversation, literal)).error).toBeUndefined()
    await view.until(settled(2))
    expect(transcript(view.seen())).toContain(`user: ${literal}`)
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})

test("openai-instructions: every tool ChatGPT's instructions name is one its request offers, by the same name", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using session = await conversationWith(fake, { cwd: project })
  await session.submit("hello")
  await session.view.until(settled(1))
  const { instructions, tools } = JSON.parse(fake.responses()[0]!.body)
  const offered: Array<string> = tools.map((tool: { name: string }) => tool.name)
  const named = [...(instructions as string).matchAll(/`([^`]+)`/g)].map((match) => match[1]!)
  // A name that differs from an offered tool's only in case is a tool the model is told of but not offered.
  const toolLike = named.filter((name) => offered.some((tool) => tool.toLowerCase() === name.toLowerCase()))
  expect(toolLike).toEqual(expect.arrayContaining(["read", "grep", "glob", "write", "edit", "apply_patch", "bash"]))
  expect(toolLike.filter((name) => !offered.includes(name))).toEqual([])
})

test("skills-found: a conversation outside any repository is told only its own folder's skills, the home's and the person's", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using session = await conversationWith(fake, {
    cwd: (home) => {
      project(home)
      write(join(home, "loose", ".agents", "skills", "near", "SKILL.md"), "---\ndescription: Here\n---\n")
      return join(home, "loose")
    },
  })
  await session.submit("hello")
  await session.view.until(settled(1))
  const instructions = instructionsOf(fake, 0)
  expect(instructions).toContain("- near: Here")
  expect(instructions).toContain("- ship: Ship it carefully")
  expect(instructions).toContain("- workflow: The person's workflow")
  expect(instructions).not.toContain("- review:")
  expect(instructions).not.toContain("Repo rules.")
  expect(instructions).toContain("Home rules.")
})

test("start-instructions: ChatGPT is told the instructions its conversation started with, after the AGENTS.md files, and a subagent's follow its parent's", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("subagent")
  await using session = await conversationWith(fake, { cwd: project, instructions: "Report with attn when done." })
  await session.submit("Ask a scout where the gnome lives.")
  await session.view.until(settled(1), DEADLINE)
  expectRequests(fake, expected)
  const parent = instructionsOf(fake, 0)
  expect(parent).toEndWith("\n\n<instructions>\nReport with attn when done.\n</instructions>")
  expect(parent.indexOf("Report with attn when done.")).toBeGreaterThan(parent.indexOf("App override rules."))
  // A forked subagent starts from its parent's instructions, and its own arrive after the inherited history.
  expect(instructionsOf(fake, 1)).toBe(parent)
  const update = (JSON.parse(fake.responses()[1]!.body).input as Array<any>).at(-1)
  expect(update.role).toBe("developer")
  expect(update.content[0].text).toBe(
    'Updated system prompt section "instructions":\n\n<instructions>\nReport with attn when done.\n\nYour task name is /root/scout. You are a worker; your final answer goes to /root.\n</instructions>',
  )
})

test("worker-types, cache-fork-worker: an agent of a type gets its parent's instructions, its notice, its type's instructions and its model, and fork_turns none leaves the parent's history out", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("subagent_of_a_type")
  await using session = await conversationWith(fake, {
    instructions: "Report with attn when done.",
    cwd: (home) => {
      // The fake's Claude Code config directory is the home's `claude` folder.
      write(
        join(home, "claude", "agents", "reviewer.md"),
        "---\nname: reviewer\ndescription: Reviews diffs\nmodel: gpt-6-luna\n---\nBe strict about tests.",
      )
      return home
    },
  })
  await session.submit("Get the diff reviewed.")
  await session.view.until(settled(1), DEADLINE)
  // The type names a model ChatGPT lists, so the reviewer runs on it.
  expectRequests(fake, expected.with(1, { ...(expected[1] as object), model: "gpt-6-luna" }))

  const [parent, child] = [instructionsOf(fake, 0), instructionsOf(fake, 1)]
  expect(parent).toContain(
    "# Agent types\n\nThe agent types `start_worker` takes as `agent_type`:\n- reviewer: Reviews diffs",
  )
  // The reviewer can spawn too, so it is told the types as well; its instructions follow its parent's.
  expect(child).toContain(
    "# Agent types\n\nThe agent types `start_worker` takes as `agent_type`:\n- reviewer: Reviews diffs",
  )
  expect(child).toEndWith(
    "\n\n<instructions>\nReport with attn when done.\n\nYour task name is /root/review. You are a worker; your final answer goes to /root.\n\n# You are a reviewer agent\n\nBe strict about tests.\n</instructions>",
  )
  expect(JSON.parse(fake.responses()[1]!.body).input).toHaveLength(1)
  const listed = (await session.client.call("conversation/list")).result as Array<{ lineage?: unknown }>
  expect(listed.map((conversation) => conversation.lineage).filter(Boolean)).toEqual([
    expect.objectContaining({ task: "/root/review", title: "review", agentType: "reviewer" }),
  ])
})

test("worker-types, code-mode-models: a code-mode model that can start workers is told the agent types, and so is its worker", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("code_mode_subagent_of_a_type")
  await using session = await conversationWith(fake, {
    model: "gpt-6.1-sol",
    cwd: (home) => {
      write(
        join(home, "claude", "agents", "reviewer.md"),
        "---\nname: reviewer\ndescription: Reviews diffs\n---\nBe strict.",
      )
      return home
    },
  })
  await session.submit("Get the diff reviewed.")
  await session.view.until(settled(1), DEADLINE)
  expectRequests(fake, expected)
  const [parent, child] = [instructionsOf(fake, 0), instructionsOf(fake, 1)]
  expect(parent).toContain(
    "# Agent types\n\nThe agent types `start_worker` takes as `agent_type`:\n- reviewer: Reviews diffs",
  )
  expect(child).toContain("# You are a reviewer agent\n\nBe strict.")
  expect(child).toContain(
    "# Agent types\n\nThe agent types `start_worker` takes as `agent_type`:\n- reviewer: Reviews diffs",
  )
  expect(session.said().slice(-2)).toEqual(["assistant: Reviewed.", "run_end: answered"])
})

test("worker-provider, worker-types, worker-section, codemode-tool: an advertised agent type reaches a Claude worker, using its model only when Claude lists it", async () => {
  for (const [typeModel, workerModel] of [
    ["gpt-6-luna", undefined],
    ["opus", "opus"],
  ] as const) {
    await using fake = new FakeOpenAi()
    const expected = fake.play("code_mode_worker_on_claude")
    using claude = new FakeClaude("models", "text")
    await using session = await conversationWith(fake, {
      model: "gpt-6.1-sol",
      claude: claude.options,
      cwd: (home) => {
        write(
          join(home, ".claude", "agents", "reviewer.md"),
          "---\nname: reviewer\ndescription: Reviews diffs\nmodel: " + typeModel + "\n---\nBe strict about tests.",
        )
        return home
      },
    })
    await session.submit("Ask Claude to use the reviewer type and reply with: fixture text ok")
    await session.view.until(settled(1), DEADLINE)
    expectRequests(fake, expected)
    const parent = instructionsOf(fake, 0)
    expect(parent).toContain(
      "Workers. This session can start workers with the start_worker tool. A worker is an agent in a conversation of its own",
    )
    expect(parent).toContain(
      "# Agent types\n\nThe agent types `start_worker` takes as `agent_type`:\n- reviewer: Reviews diffs",
    )
    const input = JSON.parse(fake.responses()[1]!.body).input as Array<{ type: string; output?: unknown }>
    expect(input.find((item) => item.type === "custom_tool_call_output")?.output).toMatch(/Output:\n\nfixture text ok$/)
    const listed = (await session.client.call("conversation/list")).result as Array<{
      model: { provider: string; model?: string }
      lineage?: { task?: string; agentType?: string }
    }>
    const worker = listed.find((each) => each.lineage?.task === "/root/poet")
    expect(worker?.lineage?.agentType).toBe("reviewer")
    expect(worker?.model.provider).toBe("claude")
    expect(worker?.model.model).toBe(workerModel)
    const spawn = claude.spawns()[0]!
    if (workerModel === undefined) expect(spawn).not.toHaveProperty("--model")
    else expect(spawn["--model"]).toBe(workerModel)
    const initialize = claude.log().find((entry) => entry.initialize && entry.probe === undefined)?.initialize
    expect(initialize.appendSystemPrompt).toContain("# You are a reviewer agent\n\nBe strict about tests.")
    expect(claude.userTexts()).toEqual([[expect.stringMatching(/Payload:\nReply with exactly: fixture text ok$/)]])
    expect(session.said().slice(-2)).toEqual(["assistant: Claude says: fixture text ok", "run_end: answered"])
  }
})

test("code-mode-models, openai-code-mode, codemode-grammar, codemode-tool: a model ChatGPT marks code-mode-only is offered codemode alone, writes raw JavaScript for it, and gets the script's result", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("codemode_script")
  await using session = await conversationWith(fake, { model: "gpt-6.1-sol" })
  await session.submit("compute 2 + 2")
  await session.view.until(settled(1))
  expectRequests(fake, expected)
  // F10's recorded call is `text(2 + 2);`, which the sandbox ran.
  const input = JSON.parse(fake.responses()[1]!.body).input as Array<{ type: string; output?: unknown }>
  const output = input.find((item) => item.type === "custom_tool_call_output")?.output
  expect(output).toMatch(/^Script completed\nWall time \d+\.\d seconds\nOutput:\n\n4$/)
  expect(session.said()).toEqual(["user: compute 2 + 2", "assistant: ", "assistant: Hello there", "run_end: answered"])
})

test("code-mode-models: a model that takes sigma's tools directly is offered them, and not codemode", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using session = await conversationWith(fake)
  await session.submit("hello")
  await session.view.until(settled(1))
  const { tools } = JSON.parse(fake.responses()[0]!.body) as { tools: Array<{ name: string }> }
  expect(tools.map((tool) => tool.name)).toContain("bash")
  expect(tools.map((tool) => tool.name)).not.toContain("codemode")
})

const userEntries = (watch: ViewWatch) => watch.seen().filter((entry) => entry.kind === "sigma.user")

test("skills-list, skills-attach, skills-snapshot: a skill named in a message comes with it as SKILL.md read then, for the model and every client", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  fake.play("text_answer")
  const home = tempHome()
  const cwd = project(home.dir)
  await using session = await conversationWith(fake, { home, cwd: () => cwd })
  const listed = await session.client.call("skills/list", { conversation: session.conversation })
  expect(listed.result.map((skill: { name: string; description: string }) => [skill.name, skill.description])).toEqual([
    ["plain", ""],
    ["review", "Nearer review"],
    ["ship", "Ship it carefully"],
    ["workflow", "The person's workflow"],
  ])
  await session.submit("/review this, then $ship, $workflow and $nothing.")
  await session.view.until(settled(1))
  const nearer = join(home.dir, "repo", "app", ".claude", "skills", "review", "SKILL.md")
  writeFileSync(nearer, "---\nname: review\ndescription: Nearer review\n---\nLook again.")
  await session.submit("$review once more")
  await session.view.until(settled(2))
  const [first, second] = userEntries(session.view).map((entry) => entry.data as { skills?: Array<any> })
  expect(first!.skills).toEqual([
    { name: "review", path: nearer, text: expect.stringContaining("Look nearer.") },
    { name: "ship", path: join(home.dir, "skills", "ship", "SKILL.md"), text: expect.stringContaining("Ship.") },
    { name: "workflow", path: join(personalSkills(home.dir), "workflow", "SKILL.md"), text: expect.any(String) },
  ])
  expect(second!.skills).toEqual([{ name: "review", path: nearer, text: expect.stringContaining("Look again.") }])
  const sent = fake.responses().map((request) => JSON.stringify(JSON.parse(request.body).input))
  expect(sent[0]).toContain("<name>review</name>")
  expect(sent[0]).toContain("Look nearer.")
  expect(sent[0]).toContain("<name>ship</name>")
  // The second request carries the first message as it was placed, and the second with the file as it is now.
  expect(sent[1]).toContain("Look nearer.")
  expect(sent[1]).toContain("Look again.")
})

test("image-attach: images sent with a prompt reach the model after its text, one past its limits resized, and every client sees their names", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  await using session = await conversationWith(fake)
  const image = (name: string, bytes: Uint8Array) => ({
    name,
    data: Buffer.from(bytes).toString("base64"),
    mimeType: "image/png",
  })
  const sent = await session.client.call("conversation/submit", {
    conversation: session.conversation,
    requestId: crypto.randomUUID(),
    author: person("ada"),
    text: "what differs?",
    images: [image("small.png", png(4, 4)), image("wide.png", png(3000, 40))],
  })
  expect(sent.error).toBeUndefined()
  await session.view.until(settled(1))
  expect(userEntries(session.view).map((entry) => (entry.data as { images?: Array<string> }).images)).toEqual([
    ["small.png", "wide.png"],
  ])
  const input = JSON.parse(fake.responses()[0]!.body).input as Array<{ role?: string; content?: Array<any> }>
  const content = input.find((item) => item.role === "user")!.content!
  expect(content.map((part) => part.type)).toEqual(["input_text", "input_image", "input_image"])
  expect(content[0].text).toBe("what differs?")
  const [small, wide] = content.slice(1).map((part) => {
    const [, mimeType, data] = /^data:(.+);base64,(.+)$/.exec(part.image_url)!
    return imageDimensions(Buffer.from(data!, "base64"), mimeType!)
  })
  expect(small).toEqual({ width: 4, height: 4 })
  expect(wide!.width).toBeLessThanOrEqual(2000)
})

test("image-attach: an image the server cannot decode is refused by name, and nothing is submitted", async () => {
  await using fake = new FakeOpenAi()
  await using session = await conversationWith(fake)
  const refused = await session.client.call("conversation/submit", {
    conversation: session.conversation,
    requestId: crypto.randomUUID(),
    author: person("ada"),
    text: "look",
    images: [{ name: "broken.png", data: Buffer.from("not a picture").toString("base64"), mimeType: "image/png" }],
  })
  expect(refused.error?.data[0]?.error).toMatchObject({
    _tag: "UnreadableImage",
    name: "broken.png",
    message: expect.stringContaining("broken.png (image/png) cannot be decoded"),
  })
  expect(userEntries(session.view)).toEqual([])
  expect(fake.responses()).toHaveLength(0)
})

test("skills-list: a conversation on a provider that finds its own skills lists none, and an unknown one is refused", async () => {
  await using server = await runningServer([])
  const client = await RawClient.connect(server.home.socket)
  const conversation = (
    await client.call("conversation/start", { author: person("ada"), cwd: project(server.home.dir) })
  ).result.conversation as string
  expect((await client.call("skills/list", { conversation })).result).toEqual([])
  const unknown = await client.call("skills/list", { conversation: "nowhere" })
  expect(unknown.error?.data[0]?.error?._tag).toBe("NoSuchConversation")
  client.close()
})

test("openai-invalid: a sign-in file that is not one fails the run, naming the file", async () => {
  await using fake = new FakeOpenAi()
  await using session = await conversationWith(fake, { signedIn: false, model: SHIPPED_MODEL })
  const path = join(session.server.home.dir, "auth", "openai.json")
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, JSON.stringify({ hello: "there" }))
  await session.submit("hello")
  await session.view.until(settled(1))
  expect(session.said().at(-1)).toBe(`run_end: failed (${path} is not valid)`)
  expect(fake.responses()).toHaveLength(0)
})

test("openai-expired, signin-signed-out-end: a sign-in whose refresh is turned down fails the run, its end says the account is signed out, and ChatGPT is listed signed out, saying why", async () => {
  await using fake = new FakeOpenAi()
  await using session = await conversationWith(fake, { signedIn: false, model: SHIPPED_MODEL })
  await signIn(session.server.home, "first", Date.now() - 1000)
  await session.submit("hello")
  await session.view.until(settled(1))
  const expired = "the ChatGPT sign-in expired; sign in again (token refresh failed (400: invalid_grant))"
  expect(session.said().at(-1)).toBe(`run_end: failed (${expired})`)
  expect(runEnds(session.view.seen()).at(-1)).toEqual({
    outcome: "failed",
    message: expired,
    reason: "signed_out",
    provider: "openai",
  })
  const providers = (await session.client.call("providers/list", { refresh: true })).result as Array<any>
  expect(providers.find((provider) => provider.id === "openai").health).toMatchObject({
    status: "signed_out",
    message: expired,
  })
})

test("openai-expired, run-retry-live: a refresh ChatGPT could not answer is tried again, and is not read as signed out", async () => {
  await using fake = new FakeOpenAi()
  fake.tokenOutage(503)
  await using session = await conversationWith(fake, { signedIn: false, model: SHIPPED_MODEL })
  await signIn(session.server.home, "first", Date.now() - 1000)
  await session.submit("hello")
  const live = () =>
    session.view.view().docs["pi.live"] as { generation?: { retry?: { at: number; error: string } } } | undefined
  await session.view.until(() => live()?.generation?.retry !== undefined)
  expect(live()!.generation!.retry!.error).toBe(
    "could not refresh the ChatGPT sign-in (token refresh failed (503: temporarily_unavailable))",
  )
  const providers = (await session.client.call("providers/list", { refresh: true })).result as Array<any>
  expect(providers.find((provider) => provider.id === "openai").health.status).toBe("ready")
  await session.client.call("conversation/interrupt", { author: person("ada"), conversation: session.conversation })
  await session.view.until(settled(1))
  expect(runEnds(session.view.seen()).map((end) => end.outcome)).toEqual(["interrupted"])
})

test("openai-credential-command: a provider whose credential_command prints its token is answered with that token, asks again once it has expired, and keeps no sign-in", async () => {
  await using fake = new FakeOpenAi()
  for (let i = 0; i < 3; i++) fake.play("text_answer")
  const home = tempHome()
  const credential = new FakeCredentialCommand(join(home.dir, "credential"))
  // Expired as it arrives: used for the request that asked, and asked again for the next.
  credential.answers("first", Date.now() - 1000)
  await using session = await conversationWith(fake, {
    home,
    signedIn: false,
    config: { providers: { openai: { driver: "openai", credential_command: credential.command } } },
  })
  await session.submit("hello")
  await session.view.until(settled(1))
  credential.answers("second")
  await session.submit("again")
  await session.view.until(settled(2))
  const runs = credential.runs
  credential.answers("third")
  await session.submit("once more")
  await session.view.until(settled(3))
  expect(runEnds(session.view.seen()).map((end) => end.outcome)).toEqual(["answered", "answered", "answered"])
  expect(fake.responses().map((request) => request.headers.get("authorization"))).toEqual([
    `Bearer ${accessToken("first")}`,
    `Bearer ${accessToken("second")}`,
    `Bearer ${accessToken("second")}`,
  ])
  expect(credential.runs, "a token that has not expired is not asked for again").toBe(runs)
  const providers = (await session.client.call("providers/list", { refresh: true })).result as Array<any>
  expect(providers.find((provider) => provider.id === "openai")).toMatchObject({
    signIn: [],
    health: { status: "ready", account: `${EMAIL} · ChatGPT Plus` },
  })
  expect(existsSync(join(home.dir, "auth", "openai.json"))).toBe(false)
  expect(fake.received.filter((request) => request.path.startsWith("/api/accounts/"))).toEqual([])
})

test("openai-credential-command, signin-signed-out-end: a credential_command that fails or prints something else ends the run signed out with its first line on stderr, until it answers again", async () => {
  await using fake = new FakeOpenAi()
  const home = tempHome()
  const credential = new FakeCredentialCommand(join(home.dir, "credential"))
  credential.next({ stderr: "no openai account is enrolled\nask the person to enroll one\n", exit: 3 })
  await using session = await conversationWith(fake, {
    home,
    signedIn: false,
    model: SHIPPED_MODEL,
    config: { providers: { openai: { driver: "openai", credential_command: credential.command } } },
  })
  const named = `\`${credential.command.join(" ")}\``
  const health = async () =>
    ((await session.client.call("providers/list", { refresh: true })).result as Array<any>).find(
      (provider) => provider.id === "openai",
    ).health
  await session.submit("hello")
  await session.view.until(settled(1))
  const failed = `${named} failed (exit 3): no openai account is enrolled`
  expect(runEnds(session.view.seen()).at(-1)).toEqual({
    outcome: "failed",
    message: failed,
    reason: "signed_out",
    provider: "openai",
  })
  expect(await health()).toMatchObject({ status: "signed_out", message: failed })

  credential.next({ stdout: "token: nope\n", stderr: "warning: printed the wrong format\n" })
  await session.submit("again")
  await session.view.until(settled(2))
  const unread = `${named} printed no {"access_token", "expires_at_ms"}: warning: printed the wrong format`
  expect(runEnds(session.view.seen()).at(-1)).toMatchObject({
    outcome: "failed",
    message: unread,
    reason: "signed_out",
  })
  expect(fake.responses()).toHaveLength(0)

  credential.answers("first")
  fake.play("text_answer")
  await session.submit("once more")
  await session.view.until(settled(3))
  expect(runEnds(session.view.seen()).at(-1)).toMatchObject({ outcome: "answered" })
  expect(await health()).toMatchObject({ status: "ready" })
})

test("openai-credential-command, signin-signed-out-end: a token ChatGPT turns down is asked for again, and while the command still prints it no run sends it and the provider is listed signed out", async () => {
  await using fake = new FakeOpenAi()
  const home = tempHome()
  const credential = new FakeCredentialCommand(join(home.dir, "credential"))
  credential.answers("revoked")
  const refused = {
    http: { status: 401, body: { error: { message: "Your authentication token has been invalidated." } } },
  }
  fake.reply(refused)
  fake.reply(refused)
  await using session = await conversationWith(fake, {
    home,
    signedIn: false,
    config: { providers: { openai: { driver: "openai", credential_command: credential.command } } },
  })
  const health = async () =>
    ((await session.client.call("providers/list", { refresh: true })).result as Array<any>).find(
      (provider) => provider.id === "openai",
    ).health
  const before = credential.runs
  await session.submit("hello")
  await session.view.until(settled(1))
  expect(runEnds(session.view.seen()).at(-1)).toMatchObject({ outcome: "failed", reason: "signed_out" })
  expect(credential.runs, "the turned-down token is asked for again before the request goes again").toBeGreaterThan(
    before,
  )
  expect(fake.responses().map((request) => request.headers.get("authorization"))).toEqual([
    `Bearer ${accessToken("revoked")}`,
    `Bearer ${accessToken("revoked")}`,
  ])
  const turnedDown = `ChatGPT turned down the token \`${credential.command.join(" ")}\` prints`
  expect(await health()).toMatchObject({ status: "signed_out", message: turnedDown })
  const asked = credential.runs
  await session.submit("still")
  await session.view.until(settled(2))
  expect(runEnds(session.view.seen()).at(-1)).toMatchObject({
    outcome: "failed",
    message: turnedDown,
    reason: "signed_out",
  })
  expect(credential.runs, "the command is asked again for the run").toBeGreaterThan(asked)
  expect(fake.responses(), "a token ChatGPT turned down is never sent again").toHaveLength(2)

  credential.answers("fresh")
  expect(await health()).toMatchObject({ status: "ready" })
  fake.play("text_answer")
  await session.submit("again")
  await session.view.until(settled(3))
  expect(runEnds(session.view.seen()).at(-1)).toMatchObject({ outcome: "answered" })
  expect(fake.responses().map((request) => request.headers.get("authorization"))).toEqual([
    `Bearer ${accessToken("revoked")}`,
    `Bearer ${accessToken("revoked")}`,
    `Bearer ${accessToken("fresh")}`,
  ])
})

test("openai-credential-command, signin-cannot: signing in to or out of a provider whose credential_command supplies its token is refused, saying so, and a provider without one still signs in", async () => {
  await using fake = new FakeOpenAi()
  const home = tempHome()
  try {
    const credential = new FakeCredentialCommand(join(home.dir, "credential"))
    credential.answers("first")
    await using server = await runningServer([], {
      home,
      openai: fake.options(),
      config: {
        providers: {
          openai: { driver: "openai", credential_command: credential.command },
          "openai-own": { driver: "openai" },
        },
      },
    })
    const client = await RawClient.connect(server.home.socket)
    const refusal = `this provider's credential comes from its credential_command, \`${credential.command.join(" ")}\`, so sigma does not sign it in or out`
    const runs = credential.runs
    for (const reply of [
      await client.call("auth/start", { provider: "openai" }),
      await client.call("auth/start", { provider: "openai", method: "browser" }),
      await client.call("auth/logout", { provider: "openai" }),
    ]) {
      expect(errorTag(reply)).toBe("CannotSignIn")
      expect(JSON.stringify(reply.error)).toContain(JSON.stringify(refusal).slice(1, -1))
    }
    expect(credential.runs, "refusing asks nothing of the command").toBe(runs)
    const own = (await client.call("auth/start", { provider: "openai-own" })).result as { phase: string }
    expect(own.phase).toBe("starting")
    expect(existsSync(join(home.dir, "auth", "openai.json"))).toBe(false)
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})

// The model the ephemeral recordings were made on: the account's first listed when they were.
const EPHEMERAL_MODEL = "gpt-6.1-terra"
const YES_OR_NO = {
  type: "object",
  properties: { answer: { type: "string", enum: ["yes", "no"] } },
  required: ["answer"],
  additionalProperties: false,
}
const ephemeralServer = async (fake: FakeOpenAi) => {
  const server = await runningServer([], { openai: fake.options() })
  await signIn(server.home)
  const client = await RawClient.connect(server.home.socket)
  return {
    client,
    run: (payload: Record<string, unknown>) =>
      client.call("ephemeral/run", { provider: "openai", model: EPHEMERAL_MODEL, effort: "low", ...payload }),
    [Symbol.asyncDispose]: async () => {
      client.close()
      await server[Symbol.asyncDispose]()
    },
  }
}

test("ephemeral-answer: an ephemeral run on ChatGPT answers with its system prompt alone and no tools, and the home keeps no conversation and no usage", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("ephemeral_text")
  await using server = await ephemeralServer(fake)
  const reply = await server.run({ system: "You answer in one word.", prompt: "Is the sky blue on a clear day?" })
  expect(reply.result).toMatchObject({ text: "Yes.", provider: "openai", model: EPHEMERAL_MODEL, turns: 1 })
  expect(reply.result.usage).toMatchObject({ input: 25, output: 6 })
  // Sigma's own instructions and tools stay out: the request carries only what the caller gave.
  expectRequests(fake, expected)
  expect((await server.client.call("conversation/list")).result).toEqual([])
  expect((await server.client.call("usage/get", {})).result).toEqual({ models: {}, tools: {} })
})

test("ephemeral-schema: an ephemeral run on ChatGPT asks for strict structured output and answers the value its schema matches", async () => {
  await using fake = new FakeOpenAi()
  const expected = fake.play("ephemeral_schema")
  await using server = await ephemeralServer(fake)
  const reply = await server.run({
    system: "You classify questions.",
    prompt: "Is the sky blue on a clear day?",
    schema: YES_OR_NO,
  })
  expectRequests(fake, expected)
  expect(JSON.parse(fake.responses()[0]!.body).text.format).toEqual({
    type: "json_schema",
    name: "answer",
    schema: YES_OR_NO,
    strict: true,
  })
  expect(reply.result).toMatchObject({ text: '{"answer":"yes"}', output: { answer: "yes" }, turns: 1 })
})

test("ephemeral-schema: an ephemeral run whose answer does not match its schema fails saying where", async () => {
  await using fake = new FakeOpenAi()
  fake.play("ephemeral_schema")
  await using server = await ephemeralServer(fake)
  const onlyNo = { ...YES_OR_NO, properties: { answer: { type: "string", enum: ["no"] } } }
  const reply = await server.run({ prompt: "Is the sky blue on a clear day?", schema: onlyNo })
  expect(errorTag(reply)).toBe("EphemeralFailed")
  expect(reply.error!.message).toStartWith("the answer does not match the schema (/answer: ")
  expect(reply.error!.message).toEndWith(': {"answer":"yes"}')
})

test("ephemeral-concurrent: ephemeral runs on ChatGPT at once each answer their own prompt, while a conversation's run works beside them", async () => {
  await using fake = new FakeOpenAi()
  const conversationGate = Promise.withResolvers<void>()
  const firstGate = Promise.withResolvers<void>()
  fake.play("text_answer", {}, conversationGate.promise)
  await using session = await conversationWith(fake)
  await session.submit("hello")
  await deadline(fake.requested(1), DEADLINE, "the conversation's request")

  fake.play("ephemeral_text", {}, firstGate.promise)
  fake.play("ephemeral_schema")
  const ephemeral = (payload: Record<string, unknown>) =>
    session.client.call("ephemeral/run", {
      provider: "openai",
      model: EPHEMERAL_MODEL,
      prompt: "Is the sky blue on a clear day?",
      ...payload,
    })
  const first = ephemeral({ system: "You answer in one word." })
  await deadline(fake.requested(2), DEADLINE, "the first ephemeral run's request")
  // The second answers while the first and the conversation still wait on their models.
  const second = await ephemeral({ system: "You classify questions.", schema: YES_OR_NO })
  expect(second.result).toMatchObject({ output: { answer: "yes" } })
  firstGate.resolve()
  expect((await first).result).toMatchObject({ text: "Yes." })

  conversationGate.resolve()
  await session.view.until(settled(1))
  expect(session.said()).toEqual(["user: hello", "assistant: Hello there", "run_end: answered"])
  const listed = (await session.client.call("conversation/list")).result as Array<{ id: string }>
  expect(listed.map((info) => info.id)).toEqual([session.conversation])
})
