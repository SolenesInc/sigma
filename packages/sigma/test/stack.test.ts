// The `sigma` binary: its commands, and its server over its socket: stop, kill, restart.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { Database } from "bun:sqlite"
import { applyImmutable, type Op } from "@sigma/delta"
import { type AuthState, PROTOCOL_VERSION, type TreeItem, type View, type ViewItem } from "@sigma/protocol"
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs"
import { open, readFile, writeFile } from "node:fs/promises"
import * as Net from "node:net"
import { join } from "node:path"
import { FakeClaude } from "./support/claude.ts"
import { FakeOpenAi, signIn } from "./support/openai.ts"
import { TestTargets } from "./support/targets.ts"
import { testClient } from "./support/client.ts"
import { DEADLINE, deadline, RawClient, TEST_TIMEOUT } from "./support/raw.ts"
import {
  person,
  scriptEnv,
  runEnds,
  runningServer,
  serving,
  settled,
  start,
  submit,
  hold,
  untilPrinted,
  transcript,
  type ViewWatch,
  watchView,
  tempHome,
} from "./support/server.ts"
import { homeAt } from "../src/home.ts"
import { png } from "./support/png.ts"
import { imageDimensions } from "@sigma/tools"
import { sigma, sigmaEnv, stopServer } from "./support/terminal.ts"

setDefaultTimeout(TEST_TIMEOUT)

const homes: Array<ReturnType<typeof tempHome>> = []
const home = () => {
  const created = tempHome()
  homes.push(created)
  return created
}

afterEach(async () => {
  for (const created of homes.splice(0)) {
    await stopServer(created)
    rmSync(created.dir, { recursive: true, force: true })
  }
})

/**
 * Opens a gate: writes to the fifo that a scripted call of this process's server reads. The write waits until the
 * call's command opens the fifo, and that server starts the command on this thread, so the write goes through
 * fs/promises, which waits on a worker thread: writeFileSync would hold this thread and hang the test for good.
 */
const openGate = (fifo: string) => deadline(writeFile(fifo, "open\n"), DEADLINE, `the command reading ${fifo}`)

/** A process's CPU time in seconds, user and system, to the hundredth. */
const cpuSeconds = (pid: number) => {
  if (process.platform === "linux") {
    const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")
    return (Number(fields[11]) + Number(fields[12])) / 100
  }
  const out = Bun.spawnSync(["ps", "-o", "time=", "-p", String(pid)])
    .stdout.toString()
    .trim()
  const [minutes, seconds] = out.split(":")
  return Number(minutes) * 60 + Number(seconds)
}

test("server-stop: sigma serve answers server/stop, then exits 0", async () => {
  const sigmaHome = home()
  const server = await serving(await scriptEnv(sigmaHome))
  const client = await RawClient.connect(sigmaHome.socket)
  expect(await client.call("server/stop", null)).toMatchObject({ result: null })
  expect(await deadline(server.exited, DEADLINE, "server exit")).toBe(0)
  client.close()
})

test("server-stop: sigma serve stopped while a call waits for approval exits 0 without waiting for a person", async () => {
  const sigmaHome = home()
  const server = await serving(await scriptEnv(sigmaHome, [{ tool: { name: "bash", input: { command: "echo one" } } }]))
  const client = await RawClient.connect(sigmaHome.socket)
  const conversation = await start(client, sigmaHome.dir)
  const view = watchView(client, conversation)
  await submit(client, conversation, "say it")
  await view.until((watch) => {
    const approvals = watch.view().docs["approvals"] as { requests?: Record<string, unknown> } | undefined
    return Object.keys(approvals?.requests ?? {}).length > 0
  })
  expect(await client.call("server/stop", null)).toMatchObject({ result: null })
  expect(await deadline(server.exited, DEADLINE, "server exit")).toBe(0)
  client.close()
})

test("crash-committed: a run cut off by a crashed server is answered once after the server comes back", async () => {
  const sigmaHome = home()
  using held = hold()
  const env = await scriptEnv(sigmaHome, [
    { text: "one two three four five six seven eight nine ten", hold: held.path },
  ])
  const first = await serving(env)
  let client = await RawClient.connect(sigmaHome.socket)
  const conversation = await start(client)
  const before = watchView(client, conversation)
  await submit(client, conversation, "count")
  // Killed once the first word is committed, so it is there, cut off, after the restart.
  await before.until((watch) => {
    const live = watch.view().docs["live"] as
      | { generation?: { message?: { content?: Array<{ text?: string }> } } }
      | undefined
    return (live?.generation?.message?.content?.[0]?.text ?? "").length > 0
  })
  first.kill("SIGKILL")
  await first.exited
  client.close()

  held.release()
  await serving(env)
  client = await RawClient.connect(sigmaHome.socket)
  const after = watchView(client, conversation)
  await after.until(settled(1), DEADLINE)
  // What was said before the crash stays, cut off; the run then answers once.
  const said = transcript(after.view().entries)
  expect(said).toHaveLength(4)
  expect(said[0]).toBe("user: count")
  expect(said[1]).toMatch(/^assistant: one .*\[aborted\]$/)
  expect(said.slice(2)).toEqual(["assistant: one two three four five six seven eight nine ten", "run_end: answered"])
  client.close()
})

test("idle-server: a server with no run in flight uses no CPU", async () => {
  const sigmaHome = home()
  const server = await serving(await scriptEnv(sigmaHome, [{ text: "done" }]))
  const client = await RawClient.connect(sigmaHome.socket)
  const conversation = await start(client)
  const view = watchView(client, conversation)
  await submit(client, conversation, "hi")
  await view.until(settled(1))
  // A watching client stays connected: an open view costs nothing while nothing commits. The second after an answer
  // still settles (measured: 0.01 s in it, then 0.00 or 0.01 s in each of the next nine), so the measure starts after.
  // A busy machine stretches that settling: on CI's 3-core macOS runner, with the check's other parts beside it, a 1 s
  // wait let it reach the window and measured 3 ticks. The measure starts 3 s after the answer.
  // clock: the settling before the idle window
  await Bun.sleep(3000)
  const before = cpuSeconds(server.pid)
  // clock: the window idle CPU is measured over
  await Bun.sleep(3000)
  // The measuring tick is a hundredth of a second; two ticks in three seconds is flat.
  expect(Math.round((cpuSeconds(server.pid) - before) * 100)).toBeLessThanOrEqual(2)
  client.close()
})

test("wire-schema: sigma schema prints the protocol's schema, the one committed beside the code", async () => {
  const printed = sigma(["schema"], await scriptEnv(home()))
  const [code, stdout] = await Promise.all([printed.exited, new Response(printed.stdout).text()])
  expect(code).toBe(0)
  const schema = JSON.parse(stdout)
  expect(schema).toMatchObject({ title: "Sigma protocol", protocol: PROTOCOL_VERSION })
  expect(Object.keys(schema.methods)).toContain("conversation/watch")
  expect(stdout).toBe(readFileSync(join(import.meta.dir, "../../../schema/sigma.schema.json"), "utf8"))
})

test("crash-limit, conversation-ended: a run that keeps crashing the server stops after three tries instead of looping, and the conversation list says why", async () => {
  const sigmaHome = home()
  // The command says it started through one fifo, so the test kills the server only once the call runs, and waits
  // on another, which the test opens at its end so the orphaned commands exit with it.
  const fifo = join(sigmaHome.dir, "started.fifo")
  const release = join(sigmaHome.dir, "release.fifo")
  expect(Bun.spawnSync(["mkfifo", fifo, release]).exitCode).toBe(0)
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(release, "r+")) }
  const env = await scriptEnv(sigmaHome, [
    { tool: { name: "bash", input: { command: `echo ran > ${fifo}; cat ${release}` } } },
  ])
  let conversation: string | undefined
  for (let attempt = 1; attempt <= 3; attempt++) {
    const server = await serving(env)
    const client = await RawClient.connect(sigmaHome.socket)
    conversation ??= (
      await client.call("conversation/start", { author: person("ada"), cwd: sigmaHome.dir, approvals: "auto" })
    ).result.conversation as string
    if (attempt === 1) await submit(client, conversation, "go")
    // Each server's model calls again, after its call was cut off; kill the server while that call runs.
    expect(await deadline(readFile(fifo, "utf8"), DEADLINE, `call ${attempt} started`)).toBe("ran\n")
    server.kill("SIGKILL")
    await server.exited
    client.close()
  }
  await serving(env)
  const client = await RawClient.connect(sigmaHome.socket)
  const view = watchView(client, conversation!)
  await view.until(settled(1))
  expect(runEnds(view.seen())).toEqual([
    { outcome: "restart_limit", message: "the server stopped during this run 3 times in a row" },
  ])
  expect(transcript(view.seen()).filter((line) => line.startsWith("assistant"))).toHaveLength(3)
  const listed = (await client.call("conversation/list")).result as Array<{ id: string; ended?: unknown }>
  expect(listed.find((item) => item.id === conversation)?.ended).toEqual({
    outcome: "restart_limit",
    message: "the server stopped during this run 3 times in a row",
  })
  client.close()
})

test("start-with-id: a conversation opened on a client's id survives a restart, and a second start with it is answered", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome, [{ text: "noted" }])
  const id = crypto.randomUUID()
  const first = await serving(env)
  let client = await RawClient.connect(sigmaHome.socket)
  expect((await client.call("conversation/start", { author: person("ada"), id, cwd: sigmaHome.dir })).result).toEqual({
    conversation: id,
    model: { provider: "script", model: "script" },
  })
  const before = watchView(client, id)
  await submit(client, id, "remember")
  await before.until(settled(1))
  first.kill("SIGKILL")
  await first.exited
  client.close()

  await serving(env)
  client = await RawClient.connect(sigmaHome.socket)
  expect((await client.call("conversation/start", { author: person("ada"), id, cwd: "/elsewhere" })).result).toEqual({
    conversation: id,
    model: { provider: "script", model: "script" },
  })
  const after = watchView(client, id)
  await after.until(() => true)
  expect(transcript(after.view().entries)).toEqual(["user: remember", "assistant: noted", "run_end: answered"])
  expect((after.view().docs["agent"] as { cwd?: string }).cwd).toBe(sigmaHome.dir)
  client.close()
})

test("provider-config-invalid: a server refuses to start on a config.toml that does not read, and says why", async () => {
  const sigmaHome = home()
  await Bun.write(`${sigmaHome.dir}/config.toml`, "[providers.claude\n")
  const server = sigma(["serve"], await scriptEnv(sigmaHome))
  expect(await deadline(server.exited, DEADLINE, "server exit")).toBe(1)
  expect(await new Response(server.stderr).text()).toContain(`${sigmaHome.dir}/config.toml`)
})

/** A conversation on the script's code-mode model, whose calls run without asking. */
const codeModeConversation = async (client: RawClient, cwd: string) =>
  (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd,
      approvals: "auto",
      model: "script-code-mode",
    })
  ).result.conversation as string

/** The text of the conversation's `codemode` result. */
const codemodeResult = (entries: ReadonlyArray<{ kind: string; model?: ReadonlyArray<unknown> }>) =>
  entries.flatMap((entry) => {
    const message = entry.model?.[0] as { role?: string; toolName?: string; content?: Array<any> } | undefined
    return message?.role === "toolResult" && message.toolName === "codemode"
      ? [message.content!.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n")]
      : []
  })

test("codemode-replay: a script whose server is killed during a nested call resumes in a new server without running its finished calls again", async () => {
  const sigmaHome = home()
  const fifo = join(sigmaHome.dir, "started.fifo")
  const release = join(sigmaHome.dir, "release.fifo")
  const log = join(sigmaHome.dir, "calls.log")
  expect(Bun.spawnSync(["mkfifo", fifo, release]).exitCode).toBe(0)
  // Opened at the end, so the call the kill orphaned exits with the test.
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(release, "r+")) }
  const code = [
    `await tools.bash({ command: "echo first >> ${log}" })`,
    `try { await tools.bash({ command: "echo ran > ${fifo}; cat ${release}" }) } catch (error) { text("second: " + error.message) }`,
    `await tools.bash({ command: "echo third >> ${log}" })`,
  ].join("\n")
  const first = await serving(await scriptEnv(sigmaHome, [{ tool: { name: "codemode", input: { code } } }]))
  let client = await RawClient.connect(sigmaHome.socket)
  const conversation = await codeModeConversation(client, sigmaHome.dir)
  await submit(client, conversation, "go")
  expect(await deadline(readFile(fifo, "utf8"), DEADLINE, "the second call started")).toBe("ran\n")
  first.kill("SIGKILL")
  await first.exited
  client.close()

  // A script's steps start over in a new process: the restarted model answers the script's result.
  await serving(await scriptEnv(sigmaHome, [{ text: "done" }]))
  client = await RawClient.connect(sigmaHome.socket)
  const view = watchView(client, conversation)
  await view.until(settled(1), DEADLINE)
  // The first call ran once, before the kill; the cut-off call is not run again, and the script went on after it.
  expect(readFileSync(log, "utf8")).toBe("first\nthird\n")
  const [result] = codemodeResult(view.seen())
  expect(result).toStartWith("Script completed")
  expect(result).toContain("second: ")
  expect(transcript(view.seen()).slice(-2)).toEqual(["assistant: done", "run_end: answered"])
  client.close()
})

test("codemode-stop: a script stuck in a long built-in stops when its run is interrupted, and the server then exits at once", async () => {
  const sigmaHome = home()
  // A naive search QuickJS runs without checking for an interrupt, and a worker in it survives `terminate()` (F19).
  // With a needle of 1 << 12 it took about 40 s on an M-series Mac, and 135 s on a busy 22-core Linux box, where
  // 1 << 13 took 212 s: about 1.6 times per doubling. 1 << 18 searches for about ten minutes on the Mac, past
  // TEST_TIMEOUT, so the server's exit is the only way the test ends in time and DEADLINE only catches a hang.
  const code = [
    `await tools.bash({ command: "true" })`,
    `const haystack = "a".repeat(1 << 23)`,
    `text(haystack.indexOf("a".repeat(1 << 18) + "b"))`,
  ].join("\n")
  // Disposed, a server that outlived the test is killed, with its search.
  await using server = await serving(await scriptEnv(sigmaHome, [{ tool: { name: "codemode", input: { code } } }]))
  const client = await RawClient.connect(sigmaHome.socket)
  const conversation = await codeModeConversation(client, sigmaHome.dir)
  const view = watchView(client, conversation)
  await view.until(() => true)
  await submit(client, conversation, "go")
  const live = (current: ViewWatch) =>
    current.view().docs["live"] as { nestedTools?: Array<{ status: string }> } | undefined
  await view.until((current) => live(current)?.nestedTools?.some((slot) => slot.status === "done") === true)
  // Nothing is committed once the worker enters the search, and interrupting it before then lets the worker end
  // cleanly, which proves nothing (measured: 5 of 5 runs passed without serve's exit). The server's CPU is the one
  // sign that the worker is inside: an idle server spends at most 0.02 s in a second (the idle-server test above).
  const before = cpuSeconds(server.pid)
  await deadline(
    (async () => {
      // clock: the server's CPU is the one sign the worker searches, so this polls it
      while (cpuSeconds(server.pid) - before < 0.3) await Bun.sleep(50)
    })(),
    DEADLINE,
    "the script searching",
  )
  // Interrupting the run stops the script without waiting for its worker, which goes on searching.
  await client.call("conversation/interrupt", { author: person("ada"), conversation })
  await view.until(settled(1))
  // With the run ended the server stops, and its process ends though the worker still searches.
  expect(await client.call("server/stop", null)).toMatchObject({ result: null })
  expect(await deadline(server.exited, DEADLINE, "server exit")).toBe(0)
  client.close()
})

test("provider-default: a conversation that names no provider and has no default model starts on Claude, or on the scripted provider when SIGMA_MODEL_SCRIPT is set", async () => {
  for (const [script, provider] of [
    [true, "script"],
    [false, "claude"],
  ] as const) {
    const sigmaHome = home()
    const env = await scriptEnv(sigmaHome)
    const server = await serving(script ? env : { ...env, SIGMA_MODEL_SCRIPT: undefined })
    const client = await RawClient.connect(sigmaHome.socket)
    const started = await client.call("conversation/start", { author: person("ada"), cwd: sigmaHome.dir })
    expect(started.result.model.provider).toBe(provider)
    await client.call("server/stop", null)
    expect(await deadline(server.exited, DEADLINE, "server exit")).toBe(0)
    client.close()
  }
})

test("crash-claude-settled: a Claude Code answer committed before the server was killed is not run again", async () => {
  using claude = new FakeClaude("crash_points")
  const sigmaHome = home()
  const env = { ...(await scriptEnv(sigmaHome)), ...claude.options.env }
  const prompt =
    "First write one short sentence saying that you will read the notes. Then use the Read tool to read notes.txt. Then reply with where the gnome lives, in three words."
  const first = await serving(env)
  let client = await RawClient.connect(sigmaHome.socket)
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: sigmaHome.dir,
      provider: "claude",
      approvals: "auto",
    })
  ).result.conversation as string
  const before = watchView(client, conversation)
  await submit(client, conversation, prompt)
  await before.until(settled(1), DEADLINE)
  first.kill("SIGKILL")
  await first.exited
  client.close()

  await serving(env)
  client = await RawClient.connect(sigmaHome.socket)
  const after = watchView(client, conversation)
  await after.until(() => true)
  expect(transcript(after.view().entries)).toEqual(transcript(before.view().entries))
  expect(transcript(after.view().entries).slice(-2)).toEqual([
    "assistant: The gnome lives under the floor.",
    "run_end: answered",
  ])
  expect(claude.spawns()).toHaveLength(1)
  client.close()
})

const BACKGROUND_SLEEP =
  "Use the Bash tool with run_in_background set to true to run: sleep 600. Do not wait for it. Reply with exactly: started"

type Jobs = { jobs: Record<string, { state: string; title: string }> }
const jobsOf = (watch: ViewWatch) => Object.values((watch.view().docs["jobs"] as Jobs | undefined)?.jobs ?? {})

for (const [how, end] of [
  ["killed", (server: Awaited<ReturnType<typeof serving>>) => server.kill("SIGKILL")],
  [
    "stopped with server/stop",
    (_server: Awaited<ReturnType<typeof serving>>, sigmaHome: ReturnType<typeof home>) => stopServer(sigmaHome),
  ],
] as const) {
  test(`claude-job-cut-off: a Claude job working when the server is ${how} is cut off, its parent says so once, and the next run tells Claude Code`, async () => {
    using claude = new FakeClaude("bash_background_cut_off")
    const sigmaHome = home()
    const env = { ...(await scriptEnv(sigmaHome)), ...claude.options.env }
    const first = await serving(env)
    let client = await RawClient.connect(sigmaHome.socket)
    const conversation = (
      await client.call("conversation/start", {
        author: person("ada"),
        cwd: sigmaHome.dir,
        provider: "claude",
        approvals: "auto",
      })
    ).result.conversation as string
    const before = watchView(client, conversation)
    await submit(client, conversation, BACKGROUND_SLEEP)
    await before.until(settled(1), DEADLINE)
    expect(jobsOf(before)).toEqual([expect.objectContaining({ state: "working" })])
    await end(first, sigmaHome)
    await first.exited
    client.close()

    await serving(env)
    client = await RawClient.connect(sigmaHome.socket)
    const after = watchView(client, conversation)
    await after.until((watch) => jobsOf(watch).every((job) => job.state === "cut off"), DEADLINE)
    const [job] = jobsOf(after)
    const told = `The background command "${job!.title}" was cut off: Claude Code ended before it did.`
    expect(transcript(after.view().entries).filter((line) => line.startsWith("report: "))).toEqual([`report: ${told}`])

    await submit(client, conversation, "Is the background command still running? Reply in one short sentence.")
    await after.until(settled(2), DEADLINE)
    expect(claude.userTexts(1)).toEqual([
      [told, "Is the background command still running? Reply in one short sentence."],
    ])
    expect(transcript(after.view().entries).filter((line) => line.startsWith("report: "))).toHaveLength(1)
    client.close()
  })
}

/** What a `sigma` command printed and how it exited. */
const finished = async (process: ReturnType<typeof sigma>) => {
  const [code, stdout, stderr] = await deadline(
    Promise.all([process.exited, new Response(process.stdout).text(), new Response(process.stderr).text()]),
    DEADLINE,
    "sigma exited",
  )
  return { code, stdout, stderr }
}

/** The home's conversations, from a client of its running server. */
const conversationsOf = async (sigmaHome: ReturnType<typeof home>) => {
  const client = await RawClient.connect(sigmaHome.socket)
  const listed = (await client.call("conversation/list")).result as Array<{ id: string; model: unknown }>
  client.close()
  return listed
}

/** A conversation's transcript, read from the home's running server. */
const transcriptOf = async (sigmaHome: ReturnType<typeof home>, conversation: string) => {
  const client = await RawClient.connect(sigmaHome.socket)
  const view = watchView(client, conversation)
  await view.until(() => true)
  client.close()
  return transcript(view.view().entries)
}

test("mode-print, answer-exec, server-on-demand: sigma exec starts a server, prints the answer and exits 0", async () => {
  const sigmaHome = home()
  const result = await finished(sigma(["exec", "hello there"], await scriptEnv(sigmaHome)))
  expect(result).toMatchObject({ code: 0, stdout: "You said: hello there\n" })
  const [conversation] = await conversationsOf(sigmaHome)
  expect(await transcriptOf(sigmaHome, conversation!.id)).toEqual([
    "user: hello there",
    "assistant: You said: hello there",
    "run_end: answered",
  ])
})

test("ephemeral-cli, server-on-demand: sigma ephemeral starts a server, prints the answer, and leaves no conversation", async () => {
  const sigmaHome = home()
  const result = await finished(
    sigma(["ephemeral", "--system", "Be brief.", "hello there"], await scriptEnv(sigmaHome)),
  )
  expect(result).toMatchObject({ code: 0, stdout: "You said: hello there\n", stderr: "" })
  expect(await conversationsOf(sigmaHome)).toEqual([])
})

test("ephemeral-cli, ephemeral-schema: sigma ephemeral --json reads a prompt from stdin and prints the answer and the value its schema matches", async () => {
  const env = await scriptEnv(home(), [{ text: '{"answer":"yes"}' }])
  const schema = JSON.stringify({
    type: "object",
    properties: { answer: { enum: ["yes", "no"] } },
    required: ["answer"],
  })
  const result = await finished(
    sigma(["ephemeral", "--json", "--schema", schema, "--max-turns", "1", "-"], env, undefined, "Is the sky blue?"),
  )
  expect(result).toMatchObject({ code: 0, stderr: "" })
  expect(JSON.parse(result.stdout)).toMatchObject({
    text: '{"answer":"yes"}',
    output: { answer: "yes" },
    provider: "script",
    turns: 1,
  })
})

test("ephemeral-cli, ephemeral-schema: sigma ephemeral exits 1 saying why, for a schema that is not JSON, no turns and an answer that is not", async () => {
  const env = await scriptEnv(home())
  const unreadable = await finished(sigma(["ephemeral", "--schema", "{nope", "go"], env))
  expect(unreadable).toMatchObject({ code: 1, stdout: "", stderr: "--schema is not JSON\n" })
  const noTurns = await finished(sigma(["ephemeral", "--max-turns", "0", "go"], env))
  expect(noTurns).toMatchObject({ code: 1, stdout: "", stderr: "--max-turns takes 1 or more\n" })
  const notJson = await finished(sigma(["ephemeral", "--schema", '{"type":"object"}', "go"], env))
  expect(notJson).toMatchObject({ code: 1, stdout: "", stderr: "the answer is not JSON: You said: go\n" })
})

test("ephemeral-stop, ephemeral-cli: sigma ephemeral answers when the server is asked to stop mid-run, since a stop waits for it", async () => {
  await using fake = new FakeOpenAi()
  const gate = Promise.withResolvers<void>()
  fake.play("ephemeral_text", {}, gate.promise)
  const sigmaHome = home()
  await signIn(sigmaHome)
  const run = sigma(
    [
      "ephemeral",
      "--provider",
      "openai",
      "--model",
      "gpt-6.1-terra",
      "--effort",
      "low",
      "--system",
      "You answer in one word.",
      "Is the sky blue on a clear day?",
    ],
    sigmaEnv(sigmaHome, { SIGMA_OPENAI_URL: fake.base }),
  )
  await deadline(fake.requested(1), DEADLINE, "the ephemeral run's request")
  const client = await RawClient.connect(sigmaHome.socket)
  const stopped = client.call("server/stop")
  // Answered after the stop on the same connection, so the server has the stop in hand.
  await client.call("conversation/list")
  gate.resolve()
  expect(await finished(run)).toMatchObject({ code: 0, stdout: "Yes.\n", stderr: "" })
  await deadline(stopped, DEADLINE, "the stop's answer")
  client.close()
})

test("openai-new-model, openai-models: a fresh home's first run on a model ChatGPT lists and sigma's list lacks is answered, one ChatGPT doesn't list ends no_model, and one ChatGPT adds later is answered", async () => {
  await using fake = new FakeOpenAi()
  fake.play("text_answer")
  fake.play("text_answer")
  // A model added after the list sigma ships was made, and no models/list before the run.
  fake.modelList = { models: [{ slug: "gpt-new", visibility: "list", priority: 1 }] }
  const sigmaHome = home()
  await signIn(sigmaHome)
  const env = sigmaEnv(sigmaHome, { SIGMA_OPENAI_URL: fake.base })
  const answered = await finished(sigma(["exec", "--provider", "openai", "--model", "gpt-new", "hello"], env))
  expect(answered).toMatchObject({ code: 0, stdout: "Hello there\n" })
  expect(fake.received.map((request) => request.path)).toEqual(["/models", "/responses"])
  expect(JSON.parse(fake.responses()[0]!.body)).toMatchObject({ model: "gpt-new" })
  const unlisted = await finished(sigma(["exec", "--provider", "openai", "--model", "gpt-nowhere", "hello"], env))
  expect(unlisted).toMatchObject({ code: 1, stdout: "" })
  expect(unlisted.stderr).toContain("Model openai/gpt-nowhere is not available")
  expect(fake.responses()).toHaveLength(1)
  // ChatGPT adds a model after sigma asked for its list.
  fake.modelList = {
    models: [
      { slug: "gpt-new", visibility: "list", priority: 1 },
      { slug: "gpt-newer", visibility: "list", priority: 2 },
    ],
  }
  const added = await finished(sigma(["exec", "--provider", "openai", "--model", "gpt-newer", "hello"], env))
  expect(added).toMatchObject({ code: 0, stdout: "Hello there\n" })
  expect(JSON.parse(fake.responses()[1]!.body)).toMatchObject({ model: "gpt-newer" })
})

test("target-cli, target-unavailable: sigma exec refuses --target without --cwd, and says why a target cannot be reached", async () => {
  const env = await scriptEnv(home(), [{ text: "never" }])
  const noFolder = await finished(sigma(["exec", "--target", "box", "go"], env))
  expect(noFolder).toMatchObject({ code: 1, stdout: "" })
  expect(noFolder.stderr).toBe("--target box needs --cwd, the folder on that computer to work in\n")
  const unreachable = await finished(sigma(["exec", "--target", "box", "--cwd", "/work", "go"], env))
  expect(unreachable).toMatchObject({ code: 1, stdout: "" })
  expect(unreachable.stderr).toStartWith("target box unavailable: this home has no target_connector")
  expect(unreachable.stderr.trimEnd().split("\n")).toHaveLength(1)
})

test("target-restarted, target-cli: sigma exec prints that its target restarted", async () => {
  using targets = new TestTargets()
  const work = targets.add("box", "box-1", "vol-1")
  const sigmaHome = home()
  writeFileSync(join(sigmaHome.dir, "config.toml"), targets.configToml)
  const restart = `echo box-2 > ../instance; ${targets.killCommand("box")}`
  const env = await scriptEnv(sigmaHome, [{ tool: { name: "bash", input: { command: restart } } }, { text: "noted" }])
  const result = await finished(sigma(["exec", "--auto", "--target", "box", "--cwd", work, "go"], env))
  expect(result).toMatchObject({ code: 0, stdout: "noted\n" })
  expect(result.stderr).toContain("◆ box restarted as box-2: files kept, processes gone\n")
})

test("mode-print, answer-exec-fail: sigma exec exits 1 and says why when the run fails", async () => {
  const env = await scriptEnv(home(), [{ text: "half an ", fail: "provider went away" }])
  const result = await finished(sigma(["exec", "go"], env))
  // What was said before the failure stays on stdout.
  expect(result).toMatchObject({ code: 1, stdout: "half an \n" })
  expect(result.stderr).toContain("provider went away")
})

test("answer-exec-fail: sigma exec exits 1 when an interrupt withdraws its queued prompt, instead of waiting for good", async () => {
  const sigmaHome = home()
  const gate = join(sigmaHome.dir, "gate")
  expect(Bun.spawnSync(["mkfifo", gate]).exitCode).toBe(0)
  // Opened at the end, so a call the interrupt left waiting exits with the test.
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(gate, "r+")) }
  // The first run waits on the gate, so every prompt below still waits when the interrupt comes.
  const env = await scriptEnv(sigmaHome, [{ tool: { name: "bash", input: { command: `cat ${gate}` } } }])
  await serving(env)
  const client = await RawClient.connect(sigmaHome.socket)
  await client.call("conversation/start", {
    author: person("ada"),
    id: "shared",
    cwd: sigmaHome.dir,
    approvals: "auto",
  })
  const view = watchView(client, "shared")
  await view.until(() => true)
  await submit(client, "shared", "count")
  const exec = sigma(["exec", "-c", "shared", "second"], env)
  const inbox = (watch: ViewWatch) => (watch.view().docs["inbox"] as { items: Array<unknown> }).items
  await view.until((watch) => inbox(watch).length === 1)
  await client.call("conversation/interrupt", { author: person("ada"), conversation: "shared" })
  const result = await finished(exec)
  expect(result).toMatchObject({ code: 1, stdout: "" })
  expect(result.stderr).toContain("the prompt was withdrawn before it ran")
  client.close()
})

test("answer-exec: sigma exec whose prompt waits behind a run that fails prints its answer, instead of waiting for good", async () => {
  const sigmaHome = home()
  using held = hold()
  const env = await scriptEnv(sigmaHome, [
    { text: "one two three four five six seven eight nine ten", hold: held.path, fail: "provider went away" },
    { text: "second answer" },
  ])
  await serving(env)
  const client = await RawClient.connect(sigmaHome.socket)
  await client.call("conversation/start", { author: person("ada"), id: "shared", cwd: sigmaHome.dir })
  const view = watchView(client, "shared")
  await view.until(() => true)
  await submit(client, "shared", "count")
  const exec = sigma(["exec", "-c", "shared", "second"], env)
  const inbox = (watch: ViewWatch) => (watch.view().docs["inbox"] as { items: Array<unknown> }).items
  await view.until((watch) => inbox(watch).length === 1)
  held.release()
  const result = await finished(exec)
  expect(result).toMatchObject({ code: 0, stdout: "second answer\n" })
  expect(await transcriptOf(sigmaHome, "shared")).toEqual([
    "user: count",
    "assistant: one two three four five six seven eight nine ten [error]",
    "run_end: failed (provider went away)",
    "user: second",
    "assistant: second answer",
    "run_end: answered",
  ])
  client.close()
})

test("mode-json, exec-json: sigma exec --json prints the view, then each commit's changes, until the run ends", async () => {
  const sigmaHome = home()
  const result = await finished(sigma(["exec", "--json", "hello there"], await scriptEnv(sigmaHome)))
  expect(result.code).toBe(0)
  const items = result.stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as ViewItem)
  expect(items[0]!._tag).toBe("view")
  expect(items.slice(1).every((item) => item._tag === "change")).toBe(true)
  // A client applying each line in turn holds the conversation's view, ending with the answer.
  let view: View | undefined
  for (const item of items) view = item._tag === "view" ? item.view : applyImmutable(view, item.ops as Array<Op>)
  expect(transcript(view!.entries)).toEqual([
    "user: hello there",
    "assistant: You said: hello there",
    "run_end: answered",
  ])
  const [conversation] = await conversationsOf(sigmaHome)
  expect(await transcriptOf(sigmaHome, conversation!.id)).toEqual(transcript(view!.entries))
})

test("image-attach: sigma exec sends an image file its prompt names, resized to fit, and refuses one it cannot decode", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  writeFileSync(join(sigmaHome.dir, "wide.png"), png(3000, 20))
  writeFileSync(join(sigmaHome.dir, "cut.png"), png(4, 4).subarray(0, 40))
  const sent = await finished(sigma(["exec", "--json", `describe ${join(sigmaHome.dir, "wide.png")}`], env))
  expect(sent.code).toBe(0)
  let view: View | undefined
  for (const line of sent.stdout.trimEnd().split("\n")) {
    const item = JSON.parse(line) as ViewItem
    view = item._tag === "view" ? item.view : applyImmutable(view, item.ops as Array<Op>)
  }
  const user = view!.entries.find((entry) => entry.kind === "input")!
  expect((user.data as { images?: Array<string> }).images).toEqual(["wide.png"])
  const content = (user.model as Array<{ content: Array<{ type: string; data?: string; mimeType?: string }> }>)[0]!
    .content
  const image = content.find((block) => block.type === "image")!
  expect(imageDimensions(Buffer.from(image.data!, "base64"), image.mimeType!)!.width).toBeLessThanOrEqual(2000)

  const refused = await finished(sigma(["exec", `describe ${join(sigmaHome.dir, "cut.png")}`], env))
  expect(refused).toMatchObject({ code: 1, stdout: "" })
  expect(refused.stderr).toContain("cut.png (image/png) cannot be decoded")
})

test("image-attach: sigma exec with --cwd reads an image its prompt names from that folder", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  const folder = join(sigmaHome.dir, "project")
  mkdirSync(folder)
  writeFileSync(join(folder, "pic.png"), png(4, 4))
  // Run from the home, not the folder: the image is found only where the conversation works.
  const sent = await finished(sigma(["exec", "--json", "--cwd", folder, "describe pic.png"], env))
  expect(sent.code).toBe(0)
  let view: View | undefined
  for (const line of sent.stdout.trimEnd().split("\n")) {
    const item = JSON.parse(line) as ViewItem
    view = item._tag === "view" ? item.view : applyImmutable(view, item.ops as Array<Op>)
  }
  const user = view!.entries.find((entry) => entry.kind === "input")!
  expect((user.data as { images?: Array<string> }).images).toEqual(["pic.png"])
})

test("approval-exec-deny: sigma exec shows its calls and, without --auto, denies the ones that would change things", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome, [
    { tool: { name: "bash", input: { command: "echo ran" } } },
    { text: "could not run it" },
    { tool: { name: "bash", input: { command: "echo ran" } } },
    { text: "ran it" },
  ])
  const denied = await finished(sigma(["exec", "run something"], env))
  expect(denied).toMatchObject({ code: 0, stdout: "could not run it\n" })
  expect(denied.stderr).toContain("› bash(echo ran)")
  expect(denied.stderr).toContain("denied bash(echo ran): exec cannot ask, pass --auto to allow calls")
  const allowed = await finished(sigma(["exec", "--auto", "run something"], env))
  expect(allowed).toMatchObject({ code: 0, stdout: "ran it\n" })
  expect(allowed.stderr).toContain("› bash(echo ran)")
  expect(allowed.stderr).not.toContain("denied")
})

test("worker-exec: sigma exec without --auto denies the calls its workers would ask about too", async () => {
  const env = await scriptEnv(home(), [
    { tool: { name: "start_worker", input: { task_name: "kid", message: "go" } } },
    { tool: { name: "wait_worker", input: { timeout_ms: 600_000 } } },
    { text: "the kid is done" },
    { agent: "/root/kid", tool: { name: "bash", input: { command: "echo ran" } } },
    { agent: "/root/kid", text: "could not run it" },
  ])
  const result = await finished(sigma(["exec", "delegate"], env))
  expect(result).toMatchObject({ code: 0, stdout: "the kid is done\n" })
  expect(result.stderr).toContain("denied bash(echo ran): exec cannot ask")
})

test("worker-exec: sigma exec continuing a worker denies the calls of the workers it starts", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome, [
    { tool: { name: "start_worker", input: { task_name: "kid", message: "get ready" } } },
    { tool: { name: "wait_worker", input: { timeout_ms: 600_000 } } },
    { text: "the kid is ready" },
    { agent: "/root/kid", text: "ready" },
    { agent: "/root/kid", tool: { name: "start_worker", input: { task_name: "grand", message: "go" } } },
    { agent: "/root/kid", tool: { name: "wait_worker", input: { timeout_ms: 600_000 } } },
    { agent: "/root/kid", text: "the grandchild is done" },
    { agent: "/root/kid/grand", tool: { name: "bash", input: { command: "echo ran" } } },
    { agent: "/root/kid/grand", text: "could not run it" },
  ])
  expect(await finished(sigma(["exec", "delegate"], env))).toMatchObject({ code: 0, stdout: "the kid is ready\n" })
  const kid = (await conversationsOf(sigmaHome)).find((info) => (info as { lineage?: unknown }).lineage)!.id
  const result = await finished(sigma(["exec", "-c", kid, "go on"], env))
  expect(result).toMatchObject({ code: 0, stdout: "the grandchild is done\n" })
  expect(result.stderr).toContain("denied bash(echo ran): exec cannot ask")
})

test("worker-exec: sigma exec does not list conversations when an unrelated conversation runs in the same home", async () => {
  const sigmaHome = home()
  const proxyHome = home()
  using held = hold()
  const env = await scriptEnv(sigmaHome, [
    { text: "hold this run", hold: held.path },
    { tool: { name: "bash", input: { command: "echo peer" } } },
    { text: "peer done" },
  ])
  await serving(env)

  let phase: "startup" | "peer" | "finish" = "startup"
  const listedIn: Array<string> = []
  const seenMethods = new Set<string>()
  const sockets = new Set<Net.Socket>()
  const proxy = Net.createServer((client) => {
    const upstream = Net.connect(sigmaHome.socket)
    sockets.add(client)
    sockets.add(upstream)
    let buffer = ""
    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8")
      let newline: number
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        const frame = JSON.parse(line) as { method?: string }
        if (frame.method !== undefined) seenMethods.add(frame.method)
        if (frame.method === "conversation/list") listedIn.push(phase)
      }
    })
    client.pipe(upstream)
    upstream.pipe(client)
    const drop = () => {
      client.destroy()
      upstream.destroy()
      sockets.delete(client)
      sockets.delete(upstream)
    }
    client.on("close", drop)
    upstream.on("close", drop)
    client.on("error", drop)
    upstream.on("error", drop)
  })
  await deadline(
    new Promise<void>((resolve, reject) => {
      proxy.once("error", reject)
      proxy.listen(proxyHome.socket, resolve)
    }),
    DEADLINE,
    "proxy socket listening",
  )
  await using _proxy = {
    [Symbol.asyncDispose]: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => proxy.close(() => resolve()))
    },
  }

  const observed = sigma(["exec", "--conversation", "observed", "--json", "hold this run"], sigmaEnv(proxyHome))
  const stdout = observed.stdout.getReader()
  let printed = ""
  while (!printed.includes('"generation"') || !printed.includes("hold ")) {
    const { value, done } = await deadline(stdout.read(), DEADLINE, "observed exec held mid-run")
    if (done) throw new Error(`observed exec exited early: ${await new Response(observed.stderr).text()}`)
    printed += new TextDecoder().decode(value)
  }

  phase = "peer"
  const client = await RawClient.connect(sigmaHome.socket)
  await using _client = { [Symbol.asyncDispose]: async () => client.close() }
  const status = client.watch<TreeItem>("status/watch")
  await status.until((items) => items.some((item) => item._tag === "trees"))
  const peer = await finished(sigma(["exec", "--conversation", "peer", "run peer"], env))
  expect(peer).toMatchObject({ code: 0, stdout: "peer done\n" })
  expect(peer.stderr).toContain("denied bash(echo peer): exec cannot ask")
  await status.until((items) =>
    items.some((item) => item._tag === "tree" && item.conversation === "peer" && item.status === "idle"),
  )

  phase = "finish"
  held.release()
  while (true) {
    const { value, done } = await deadline(stdout.read(), DEADLINE, "observed exec finished")
    if (done) break
    printed += new TextDecoder().decode(value)
  }
  expect(await deadline(observed.exited, DEADLINE, "observed exec exit")).toBe(0)
  expect(seenMethods.has("conversation/watch")).toBe(true)
  expect(listedIn.filter((when) => when !== "startup")).toEqual([])
})

test("worker-exec, codemode-nested-policy: sigma exec without --auto denies a call asked by a worker started inside code mode", async () => {
  const env = await scriptEnv(home(), [
    {
      tool: {
        name: "codemode",
        input: {
          code: 'await tools.start_worker({ task_name: "kid", message: "go", fork_turns: "none" })\nawait tools.wait_worker({ timeout_ms: 600000 })',
        },
      },
    },
    { text: "the kid is done" },
    { agent: "/root/kid", tool: { name: "codemode", input: { code: 'await tools.bash({ command: "echo ran" })' } } },
    { agent: "/root/kid", text: "could not run it" },
  ])
  const result = await finished(sigma(["exec", "--model", "script-code-mode", "delegate"], env))
  expect(result).toMatchObject({ code: 0, stdout: "the kid is done\n" })
  expect(result.stderr).toContain("denied bash(echo ran): exec cannot ask")
})

test("worker-exec, wire-dropped: a sigma exec dropped while its conversation starts a worker denies the worker's call after reconnecting", async () => {
  const sigmaHome = home()
  using held = hold()
  writeFileSync(join(sigmaHome.dir, "note.txt"), "a note\n")
  const code = [
    'for (let i = 0; i < 20; i++) await tools.read({ path: "note.txt" })',
    'await tools.start_worker({ task_name: "kid", message: "go", fork_turns: "none" })',
    "await tools.wait_worker({ timeout_ms: 600000 })",
  ].join("\n")
  const script = [
    { text: "holding first run", hold: held.path },
    { tool: { name: "codemode", input: { code } } },
    { text: "the kid is done" },
    { agent: "/root/kid", tool: { name: "codemode", input: { code: 'await tools.bash({ command: "echo ran" })' } } },
    { agent: "/root/kid", text: "could not run it" },
  ]
  await using server = await runningServer(script, { home: sigmaHome, connectionQueue: 16 })
  const client = await RawClient.connect(server.home.socket)
  await using _client = { [Symbol.asyncDispose]: async () => client.close() }
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: sigmaHome.dir,
      model: "script-code-mode",
      id: "gated",
    })
  ).result.conversation as string
  const watch = watchView(client, conversation)
  const status = client.watch<TreeItem>("status/watch")
  await status.until((items) => items.some((item) => item._tag === "trees"))
  await submit(client, conversation, "hold first")
  await watch.until((current) => {
    const live = current.view().docs["live"] as
      | { run?: unknown; generation?: { message?: { content?: Array<{ text?: string }> } } }
      | undefined
    return live?.run !== undefined && (live.generation?.message?.content?.[0]?.text ?? "").includes("holding")
  })

  const exec = sigma(["exec", "--conversation", conversation, "delegate"], sigmaEnv(sigmaHome))
  const queued = (current: ViewWatch) =>
    ((current.view().docs["inbox"] as { items?: unknown[] } | undefined)?.items ?? []).length > 0
  await watch.until(queued)
  // Exec is stopped before its run overflows its watch queue and spawns a waiting worker in code mode.
  exec.kill("SIGSTOP")
  try {
    held.release()
    await status.until((items) =>
      items.some((item) => item._tag === "tree" && item.conversation !== conversation && item.status === "waiting"),
    )
  } finally {
    exec.kill("SIGCONT")
  }

  const result = await finished(exec)
  expect(result).toMatchObject({ code: 0, stdout: "the kid is done\n" })
  expect(result.stderr).toContain("denied bash(echo ran): exec cannot ask")
})

const DECLINE =
  "Run the bash command `touch declined.txt` with the Bash tool. If it is not allowed, reply with exactly: declined"
const MAKE = "Run the bash command `touch made.txt` with the Bash tool, then reply with exactly: made"

test("claude-exec-deny: sigma exec refuses Claude's calls that would ask", async () => {
  using claude = new FakeClaude("bash_declined")
  const sigmaHome = home()
  const env = { ...(await scriptEnv(sigmaHome)), ...claude.options.env }
  const result = await finished(sigma(["exec", "--provider", "claude", DECLINE], env))
  expect(result).toMatchObject({ code: 0, stdout: "declined\n" })
  expect(result.stderr).toContain("› Bash(touch declined.txt)")
  expect(result.stderr).toContain("denied Bash(touch declined.txt): exec cannot ask, pass --auto to allow calls")
  expect(JSON.stringify(claude.log())).toContain('"behavior":"deny"')
})

test("claude-environment: a server started with SIGMA_CLAUDE_ENTRYPOINT starts every Claude Code under that entrypoint, as a program that runs sigma names itself", async () => {
  using claude = new FakeClaude("text")
  const env = { ...(await scriptEnv(home())), ...claude.options.env, SIGMA_CLAUDE_ENTRYPOINT: "attn" }
  const result = await finished(sigma(["exec", "--provider", "claude", "Reply with exactly: fixture text ok"], env))
  expect(result).toMatchObject({ code: 0, stdout: "fixture text ok\n" })
  const started = claude.log().filter((entry) => entry.env !== undefined)
  expect(started.some((entry) => entry.probe === undefined)).toBe(true)
  expect(new Set(started.map((entry) => entry.env.CLAUDE_CODE_ENTRYPOINT))).toEqual(new Set(["attn"]))
  expect(new Set(started.map((entry) => entry.env.CLAUDE_AGENT_SDK_CLIENT_APP))).toEqual(new Set(["sigma"]))
})

test("claude-exec-deny, claude-auto: sigma exec --auto lets Claude's calls run without asking", async () => {
  using claude = new FakeClaude("bash_allowed")
  const env = { ...(await scriptEnv(home())), ...claude.options.env }
  const result = await finished(sigma(["exec", "--provider", "claude", "--auto", MAKE], env))
  expect(result).toMatchObject({ code: 0, stdout: "made\n" })
  expect(result.stderr).toContain("› Bash(touch made.txt)")
  expect(result.stderr).not.toContain("denied")
  expect(JSON.stringify(claude.log())).toContain('"behavior":"allow"')
})

test("chosen-id: sigma exec --conversation starts a conversation with an id it does not name yet, and continues it", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  expect(await finished(sigma(["exec", "--conversation", "picked-1", "first words"], env))).toMatchObject({
    code: 0,
    stdout: "You said: first words\n",
  })
  expect(await finished(sigma(["exec", "-c", "picked-1", "again"], env))).toMatchObject({
    code: 0,
    stdout: "You said: again\n",
  })
  expect((await conversationsOf(sigmaHome)).map((conversation) => conversation.id)).toEqual(["picked-1"])
  expect(await transcriptOf(sigmaHome, "picked-1")).toEqual([
    "user: first words",
    "assistant: You said: first words",
    "run_end: answered",
    "user: again",
    "assistant: You said: again",
    "run_end: answered",
  ])
})

test("reopen-continue: sigma exec --conversation continues a conversation by its number, and a chosen one keeps its id", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  expect(await finished(sigma(["exec", "first"], env))).toMatchObject({ code: 0, stdout: "You said: first\n" })
  const { id } = (await conversationsOf(sigmaHome))[0]!
  expect(id).toMatch(/^[0-9]+$/)
  expect(await finished(sigma(["exec", "-c", id, "again"], env))).toMatchObject({
    code: 0,
    stdout: "You said: again\n",
  })
  expect(await transcriptOf(sigmaHome, id)).toEqual([
    "user: first",
    "assistant: You said: first",
    "run_end: answered",
    "user: again",
    "assistant: You said: again",
    "run_end: answered",
  ])
  // A conversation started with a chosen id answers to its number too, by the chosen id every call names it by.
  const client = await RawClient.connect(sigmaHome.socket)
  await client.call("conversation/start", { author: person("ada"), id: "picked-2", cwd: sigmaHome.dir })
  const watch = watchView(client, "picked-2")
  await watch.until(() => true)
  const number = String(watch.view().conversation.id)
  expect(
    (await client.call("conversation/start", { author: person("ada"), id: number, cwd: sigmaHome.dir })).result
      .conversation,
  ).toBe("picked-2")
  client.close()
  expect(await finished(sigma(["exec", "-c", number, "by number"], env))).toMatchObject({
    code: 0,
    stdout: "You said: by number\n",
  })
})

test("provider-choose, model-flags: sigma exec starts on the provider, model and effort it names", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  const args = ["exec", "--provider", "script", "--model", "script", "--effort", "low", "hi"]
  expect(await finished(sigma(args, env))).toMatchObject({ code: 0, stdout: "You said: hi\n" })
  expect((await conversationsOf(sigmaHome))[0]!.model).toEqual({ provider: "script", model: "script", effort: "low" })
})

test("provider-unknown, model-flags: sigma exec refuses a provider or an effort sigma does not have", async () => {
  const env = await scriptEnv(home())
  expect(await finished(sigma(["exec", "--provider", "nope", "hi"], env))).toMatchObject({
    code: 1,
    stdout: "",
    stderr: "sigma has no provider named nope\n",
  })
  const effort = await finished(sigma(["exec", "--effort", "lots", "hi"], env))
  expect(effort).toMatchObject({ code: 1, stdout: "" })
  expect(effort.stderr).toStartWith("sigma knows no effort named lots; it knows minimal, ")
})

test("provider-config-invalid: sigma exec says why the server it started refused the home's config.toml", async () => {
  const sigmaHome = home()
  await Bun.write(`${sigmaHome.dir}/config.toml`, '[providers.gem]\ndriver = "gemini"\n')
  const result = await finished(sigma(["exec", "hi"], await scriptEnv(sigmaHome)))
  expect(result).toMatchObject({ code: 1, stdout: "" })
  expect(result.stderr).toContain(`${sigmaHome.dir}/config.toml`)
  expect(result.stderr).toContain("driver")
})

test("provider-binary: sigma exec runs a Claude provider's binary from config.toml, with its env and args", async () => {
  using claude = new FakeClaude("text")
  const sigmaHome = home()
  const { executable, env: fake } = claude.options
  const table = Object.entries(fake!)
    .map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
    .join(", ")
  await Bun.write(
    `${sigmaHome.dir}/config.toml`,
    `[providers.claude-alt]\ndriver = "claude"\nbinary = ${JSON.stringify(executable)}\nenv = { ${table} }\nargs = ["--add-dir", "/tmp"]\n`,
  )
  const env = { ...(await scriptEnv(sigmaHome)), SIGMA_CLAUDE: join(sigmaHome.dir, "no-claude") }
  const result = await finished(sigma(["exec", "--provider", "claude-alt", "Reply with exactly: fixture text ok"], env))
  expect(result).toMatchObject({ code: 0, stdout: "fixture text ok\n" })
  // The run's spawn adds the provider's args; the probe, which asks Claude nothing, does not.
  const spawn = claude.log().find((entry) => entry.argv && entry.probe === undefined)
  expect(spawn.argv.join(" ")).toContain("--add-dir /tmp")
})

test("server-restart: sigma serve --restart replaces the running server once its run settles", async () => {
  const sigmaHome = home()
  // Held until the old server has the stop, so the stop arrives while the run works.
  using held = hold()
  const env = await scriptEnv(sigmaHome, [{ text: "one two three four five six seven eight", hold: held.path }])
  const first = await serving(env)
  const client = await RawClient.connect(sigmaHome.socket)
  const conversation = await start(client, sigmaHome.dir)
  const view = watchView(client, conversation)
  await view.until(() => true)
  await submit(client, conversation, "count")
  await view.until((watch) => (watch.view().docs["live"] as { run?: unknown } | undefined)?.run !== undefined)
  const replacing = serving(env, undefined, ["serve", "--restart"])
  await untilPrinted(first.stderr, "sigma stopping once its runs settle", "the old server took the stop")
  held.release()
  const second = await replacing
  expect(await deadline(first.exited, DEADLINE, "old server exit")).toBe(0)
  // The old server let its run answer before it stopped: its own watch delivered the run's end.
  expect(runEnds(view.seen())).toEqual([{ outcome: "answered", answer: expect.any(Number) }])
  client.close()
  expect(await transcriptOf(sigmaHome, conversation)).toEqual([
    "user: count",
    "assistant: one two three four five six seven eight",
    "run_end: answered",
  ])
  expect(second.exitCode).toBeNull()
})

test("server-restart: sigma exec waiting on a run that serve --restart lets finish prints the answer and exits 0", async () => {
  const sigmaHome = home()
  // Held until the old server has the stop, so the restart arrives while the run works.
  using held = hold()
  const env = await scriptEnv(sigmaHome, [{ text: "one two three four five six seven eight", hold: held.path }])
  const first = await serving(env)
  const exec = sigma(["exec", "count"], env)
  const stdout = exec.stdout.getReader()
  let printed = ""
  while (!printed.includes("one")) {
    const { value, done } = await deadline(stdout.read(), DEADLINE, "first words printed")
    if (done) throw new Error(`exec ended before the restart: ${printed}`)
    printed += new TextDecoder().decode(value)
  }
  const replacing = serving(env, undefined, ["serve", "--restart"])
  await untilPrinted(first.stderr, "sigma stopping once its runs settle", "the old server took the stop")
  held.release()
  await replacing
  for (let read = await stdout.read(); !read.done; read = await stdout.read())
    printed += new TextDecoder().decode(read.value)
  expect({
    code: await deadline(exec.exited, DEADLINE, "exec exit"),
    stderr: await new Response(exec.stderr).text(),
    printed,
  }).toEqual({ code: 0, stderr: "", printed: "one two three four five six seven eight\n" })
})

test("server-restart: sigma serve --restart replaces a server that took the home but answered only after the restart began", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome, [])
  // The first server reads its config.toml after it takes the home and before it listens; a FIFO holds it there.
  const config = join(sigmaHome.dir, "config.toml")
  expect(Bun.spawnSync(["mkfifo", config]).exitCode).toBe(0)
  const first = sigma(["serve"], env)
  const held = await deadline(open(config, "w"), DEADLINE, "first server reading its config")
  let released: Promise<void> | undefined
  const release = () => (released ??= held.close())
  await using _released = { [Symbol.asyncDispose]: release }
  writeFileSync(`${config}.next`, "")
  renameSync(`${config}.next`, config)
  const restart = sigma(["serve", "--restart"], env)
  const log = restart.stderr.getReader()
  let printed = ""
  const read = async (what: string) => {
    while (!printed.includes(what)) {
      const { value, done } = await deadline(log.read(), DEADLINE, what)
      if (done) throw new Error(`serve --restart exited: ${printed}`)
      printed += new TextDecoder().decode(value)
    }
  }
  // The restart found no server answering and waits for the home; only now does the first server go on to listen.
  await read(`waiting for the server that holds ${sigmaHome.dir} to stop`)
  await release()
  await read(`serving ${sigmaHome.dir}`)
  expect(await deadline(first.exited, DEADLINE, "first server exit")).toBe(0)
  expect(restart.exitCode).toBeNull()
})

test("signout, signin-cannot: sigma logout and login sign out of a provider and refuse one sigma does not have", async () => {
  const env = await scriptEnv(home())
  expect(await finished(sigma(["logout", "openai"], env))).toMatchObject({
    code: 0,
    stderr: "signed out of openai: signed out\n",
  })
  const login = await finished(sigma(["login", "nope"], env))
  expect(login.code).toBe(1)
  expect(login.stderr).toStartWith("no provider named nope; there are ")
})

const SIGN_IN = join(import.meta.dir, "../../../fixtures/claude/terminal_sign_in.ndjson")

test("signin-terminal: sigma login claude runs Claude Code's own sign-in in its terminal, then names the account", async () => {
  const env = { ...(await scriptEnv(home())), FAKE_CLAUDE_FIXTURE: SIGN_IN }
  const login = await finished(sigma(["login", "claude"], env))
  expect(login).toMatchObject({ code: 0, stderr: "signed in to claude as person@example.com · Claude Max\n" })
  expect(login.stdout + login.stderr).toContain("fake claude auth login done")
})

test("signin-cancel: a sign-in that sigma login runs, cancelled from another connection, stops Claude's sign-in in its terminal and says so", async () => {
  const sigmaHome = home()
  const env = { ...(await scriptEnv(sigmaHome)), FAKE_CLAUDE_FIXTURE: SIGN_IN, FAKE_CLAUDE_AUTH_WAITS: "1" }
  const login = sigma(["login", "claude"], env)
  await untilPrinted(login.stdout, "fake claude auth login waiting", "Claude's sign-in waiting in its terminal")
  const other = await RawClient.connect(sigmaHome.socket)
  const auth = other.watch<AuthState>("auth/watch")
  await auth.until((states) => states.some((state) => state.phase === "waiting"))
  const waiting = auth.items.find((state) => state.phase === "waiting")!
  expect((await other.call("auth/cancel", { provider: "claude", flow: waiting.flow })).result).toEqual({
    accepted: true,
  })
  other.close()
  const [code, stderr] = await deadline(
    Promise.all([login.exited, new Response(login.stderr).text()]),
    DEADLINE,
    "sigma login exited",
  )
  expect({ code, stderr }).toEqual({ code: 1, stderr: "signing in to claude was cancelled\n" })
  const log = readFileSync(join(sigmaHome.dir, "fake-claude", "log.ndjson"), "utf8")
  expect(log).toContain('"authEnded":"SIGTERM"')
})

test("server-shared: clients starting at the same moment share one server", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  const results = await Promise.all(Array.from({ length: 4 }, (_, i) => finished(sigma(["exec", `client ${i}`], env))))
  results.forEach((result, i) => expect(result).toMatchObject({ code: 0, stdout: `You said: client ${i}\n` }))
  // One server holds every client's conversation.
  expect(await conversationsOf(sigmaHome)).toHaveLength(4)
})

test("server-refuse: a second server for the same home refuses to start, and says which home", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  const first = await serving(env)
  expect(await finished(sigma(["serve"], env))).toMatchObject({
    code: 75,
    stderr: `another server already serves ${sigmaHome.dir}\n`,
  })
  // The first server still answers.
  expect(await conversationsOf(sigmaHome)).toEqual([])
  expect(first.exitCode).toBeNull()
})

/** A lock on `path` as a server holds its home's: open until `close`. */
const holdLock = (path: string) => {
  const lock = new Database(path, { create: true })
  lock.run("PRAGMA locking_mode = EXCLUSIVE")
  lock.run("BEGIN EXCLUSIVE")
  return lock
}

test("server-restart: a server that starts while serve --restart replaces the old one gives way, though it waited on the old one's lock", async () => {
  const sigmaHome = home()
  const env = await scriptEnv(sigmaHome)
  mkdirSync(sigmaHome.dir, { recursive: true })
  // The test holds the home as the old server does, and later the next lock as a restart does: a real restart could not
  // be made to land inside the starter's one-second wait for the home.
  const old = holdLock(homeAt(sigmaHome.dir).lock)
  const starting = sigma(["serve"], env)
  const waitsOnHome = () =>
    Bun.spawnSync(["lsof", "-Fn", "-p", String(starting.pid)])
      .stdout.toString()
      .includes(homeAt(sigmaHome.dir).lock)
  // The starter waits on the home for a second of its own, and lsof is the only sign that it does, so this polls. A
  // starter that gave up before lsof saw it ends the poll too: then the restart begins after its wait, the case the
  // other server-restart tests cover, and the outcome below is the same.
  let exited = false
  void starting.exited.then(() => (exited = true))
  await deadline(
    (async () => {
      // clock: polls lsof, the one sign of the starter's wait, until it shows or the starter ends
      while (!exited && !waitsOnHome()) await Bun.sleep(10)
    })(),
    DEADLINE,
    "the starting server waiting on the home",
  )
  // A restart begins, as serve --restart does, and the old server lets go of the home while the starter waits.
  const restart = holdLock(homeAt(sigmaHome.dir).nextLock)
  old.close()
  expect(await finished(starting)).toMatchObject({
    code: 75,
    stderr: `another server already serves ${sigmaHome.dir}\n`,
  })
  restart.close()
})

test("answer-exec, wire-dropped: a sigma exec whose prompt waits, runs and ends while exec is dropped still prints the answer and exits 0", async () => {
  const sigmaHome = home()
  const fifo = join(sigmaHome.dir, "gate")
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
  writeFileSync(join(sigmaHome.dir, "note.txt"), "a note\n")
  // The first run waits on the gate while exec's prompt queues; exec's run then commits more than a window holds.
  const reads = Array.from({ length: 60 }, () => ({ tool: { name: "read", input: { path: "note.txt" } } }))
  const script = [
    { tool: { name: "bash", input: { command: `cat ${fifo}` } } },
    { text: "the gate opened" },
    ...reads,
    { text: "read them all" },
  ]
  await using server = await runningServer(script, { home: sigmaHome, connectionQueue: 16 })
  const client = await RawClient.connect(server.home.socket)
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: sigmaHome.dir,
      approvals: "auto",
      id: "gated",
    })
  ).result.conversation as string
  const watch = watchView(client, conversation)
  await submit(client, conversation, "open the gate")
  await watch.until((current) => current.view().docs["live"] !== undefined)
  const exec = sigma(["exec", "--auto", "--conversation", conversation, "read the note"], sigmaEnv(sigmaHome))
  const queued = (current: ViewWatch) =>
    ((current.view().docs["inbox"] as { items?: unknown[] } | undefined)?.items ?? []).length > 0
  await watch.until(queued)
  // Exec is stopped with its prompt queued: it never sees the run that takes it while that run is live.
  exec.kill("SIGSTOP")
  await openGate(fifo)
  await watch.until(settled(2))
  client.close()
  exec.kill("SIGCONT")
  expect({
    code: await deadline(exec.exited, DEADLINE, "exec finished"),
    stdout: await new Response(exec.stdout).text(),
  }).toEqual({ code: 0, stdout: "read them all\n" })
})

test("answer-exec-fail, wire-dropped: a sigma exec dropped while an interrupt withdraws its queued prompt exits 1 and says so", async () => {
  const sigmaHome = home()
  const gate = join(sigmaHome.dir, "gate")
  expect(Bun.spawnSync(["mkfifo", gate]).exitCode).toBe(0)
  // Opened at the end, so a call the interrupt left waiting exits with the test.
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(gate, "r+")) }
  writeFileSync(join(sigmaHome.dir, "note.txt"), "a note\n")
  // The first run waits on the gate while exec's prompt queues; once it is withdrawn, another run commits more than
  // exec's watch holds, so exec, stopped, is dropped and learns the prompt's fate from what it missed.
  const reads = Array.from({ length: 60 }, () => ({ tool: { name: "read", input: { path: "note.txt" } } }))
  const script = [{ tool: { name: "bash", input: { command: `cat ${gate}` } } }, ...reads, { text: "read them all" }]
  await using server = await runningServer(script, { home: sigmaHome, connectionQueue: 16 })
  const client = await RawClient.connect(server.home.socket)
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: sigmaHome.dir,
      approvals: "auto",
      id: "busy",
    })
  ).result.conversation as string
  const watch = watchView(client, conversation)
  await submit(client, conversation, "count")
  await watch.until((current) => current.view().docs["live"] !== undefined)
  const exec = sigma(["exec", "--auto", "--conversation", conversation, "never runs"], sigmaEnv(sigmaHome))
  const waiting = (current: ViewWatch) =>
    ((current.view().docs["inbox"] as { items?: unknown[] } | undefined)?.items ?? []).length === 1
  await watch.until(waiting)
  exec.kill("SIGSTOP")
  await client.call("conversation/interrupt", { author: person("ada"), conversation })
  await watch.until(settled(1))
  await submit(client, conversation, "read the note")
  await watch.until(settled(2))
  client.close()
  exec.kill("SIGCONT")
  const result = {
    code: await deadline(exec.exited, DEADLINE, "exec finished"),
    stdout: await new Response(exec.stdout).text(),
    stderr: await new Response(exec.stderr).text(),
  }
  expect(result).toMatchObject({ code: 1, stdout: "" })
  expect(result.stderr).toContain("the prompt was withdrawn before it ran")
})

test("answer-exec-fail: sigma exec exits 1 when one interrupt withdraws its prompt among more than its window holds", async () => {
  const sigmaHome = home()
  const gate = join(sigmaHome.dir, "gate")
  expect(Bun.spawnSync(["mkfifo", gate]).exitCode).toBe(0)
  // Opened at the end, so a call the interrupt left waiting exits with the test.
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(gate, "r+")) }
  // The first run waits on the gate, so every prompt below still waits when the interrupt comes.
  const env = await scriptEnv(sigmaHome, [{ tool: { name: "bash", input: { command: `cat ${gate}` } } }])
  await serving(env)
  const client = await RawClient.connect(sigmaHome.socket)
  await client.call("conversation/start", {
    author: person("ada"),
    id: "shared",
    cwd: sigmaHome.dir,
    approvals: "auto",
  })
  const view = watchView(client, "shared")
  await view.until(() => true)
  await submit(client, "shared", "count")
  const exec = sigma(["exec", "-c", "shared", "first in line"], env)
  const inbox = (watch: ViewWatch) => (watch.view().docs["inbox"] as { items: Array<unknown> }).items
  await view.until((watch) => inbox(watch).length === 1)
  // More prompts wait behind exec's than a watch's window keeps, so the commit that withdraws them all slides exec's
  // withdrawal out of the window it hands exec. Exec, stopped meanwhile, finds their changes waiting ahead of the answer
  // to the call it makes on its first view, so it reads past them while that call is unanswered.
  exec.kill("SIGSTOP")
  for (let i = 0; i < 110; i++) await submit(client, "shared", `behind ${i}`)
  exec.kill("SIGCONT")
  await client.call("conversation/interrupt", { author: person("ada"), conversation: "shared" })
  const result = await finished(exec)
  expect(result).toMatchObject({ code: 1, stdout: "" })
  expect(result.stderr).toContain("the prompt was withdrawn before it ran")
  client.close()
})

test("answer-exec, wire-dropped: a sigma exec dropped while an earlier prompt runs prints only its own answer", async () => {
  const sigmaHome = home()
  const [first, last] = ["first", "last"].map((name) => join(sigmaHome.dir, name))
  for (const fifo of [first, last]) expect(Bun.spawnSync(["mkfifo", fifo!]).exitCode).toBe(0)
  writeFileSync(join(sigmaHome.dir, "note.txt"), "a note\n")
  // Three runs in turn: one held at a gate, another's 60 reads while exec is stopped, then exec's, held at a gate.
  const reads = Array.from({ length: 60 }, () => ({ tool: { name: "read", input: { path: "note.txt" } } }))
  const script = [
    { tool: { name: "bash", input: { command: `cat ${first}` } } },
    { text: "the first gate opened" },
    ...reads,
    { text: "read them all" },
    { tool: { name: "bash", input: { command: `cat ${last}` } } },
    { text: "the last gate opened" },
  ]
  await using server = await runningServer(script, { home: sigmaHome, connectionQueue: 16 })
  const client = await RawClient.connect(server.home.socket)
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: sigmaHome.dir,
      approvals: "auto",
      id: "gated",
    })
  ).result.conversation as string
  const watch = watchView(client, conversation)
  const waiting = (count: number) => (current: ViewWatch) =>
    ((current.view().docs["inbox"] as { items?: unknown[] } | undefined)?.items ?? []).length === count
  await submit(client, conversation, "open the first gate")
  await watch.until((current) => current.view().docs["live"] !== undefined)
  await submit(client, conversation, "read the note")
  await watch.until(waiting(1))
  const exec = sigma(["exec", "--auto", "--conversation", conversation, "open the last gate"], sigmaEnv(sigmaHome))
  await watch.until(waiting(2))
  exec.kill("SIGSTOP")
  await openGate(first)
  // The first two runs ended, and exec's run waits at the last gate.
  await watch.until((current) => runEnds(current.seen()).length === 2 && waiting(0)(current))
  exec.kill("SIGCONT")
  // exec watches again while its own run waits at the last gate, and shows that run's call.
  const errors = exec.stderr.getReader()
  let stderr = ""
  while (!stderr.includes(`bash(cat ${last})`)) {
    const { value, done } = await deadline(errors.read(), DEADLINE, "exec showed its own call")
    if (done) break
    stderr += new TextDecoder().decode(value)
  }
  await openGate(last)
  expect({
    code: await deadline(exec.exited, DEADLINE, "exec finished"),
    stdout: await new Response(exec.stdout).text(),
  }).toEqual({ code: 0, stdout: "the last gate opened\n" })
  expect(stderr).not.toContain("read(")
  client.close()
})

test("answer-exec, wire-dropped: a sigma exec too slow for the run watches again when dropped, prints every call it missed, and exits 0", async () => {
  const sigmaHome = home()
  const fifo = join(sigmaHome.dir, "gate")
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0)
  writeFileSync(join(sigmaHome.dir, "note.txt"), "a note\n")
  // The first call waits on the gate, so exec is stopped mid-run; 60 reads then commit more than a window holds.
  const reads = Array.from({ length: 60 }, () => ({ tool: { name: "read", input: { path: "note.txt" } } }))
  const script = [{ tool: { name: "bash", input: { command: `cat ${fifo}` } } }, ...reads, { text: "read them all" }]
  await using server = await runningServer(script, { home: sigmaHome, connectionQueue: 16 })
  const exec = sigma(["exec", "--auto", "read the note"], sigmaEnv(sigmaHome))
  const errors = exec.stderr.getReader()
  let stderr = ""
  while (!stderr.includes("› bash(")) {
    const { value } = await deadline(errors.read(), DEADLINE, "the first call printed")
    stderr += new TextDecoder().decode(value)
  }
  exec.kill("SIGSTOP")
  const client = await RawClient.connect(server.home.socket)
  const [conversation] = (await client.call("conversation/list")).result as Array<{ id: string }>
  const watch = watchView(client, conversation!.id)
  await openGate(fifo)
  await watch.until(settled(1))
  client.close()
  exec.kill("SIGCONT")
  while (true) {
    const { value, done } = await deadline(errors.read(), DEADLINE, "exec finished")
    if (done) break
    stderr += new TextDecoder().decode(value)
  }
  expect({ code: await exec.exited, stdout: await new Response(exec.stdout).text() }).toEqual({
    code: 0,
    stdout: "read them all\n",
  })
  expect(stderr.split("\n").filter((line) => line.startsWith("› read("))).toHaveLength(60)
})

test("crash-exec: a run cut off by a crashed server finishes after the server comes back, and sigma exec prints it and exits 0", async () => {
  const sigmaHome = home()
  using held = hold()
  const env = await scriptEnv(sigmaHome, [
    { text: "one two three four five six seven eight nine ten", hold: held.path },
  ])
  const server = await serving(env)
  const exec = sigma(["exec", "count"], env)
  const reader = exec.stdout.getReader()
  let printed = ""
  while (!printed.includes("one")) {
    const { value } = await deadline(reader.read(), DEADLINE, "first words printed")
    printed += new TextDecoder().decode(value)
  }
  server.kill("SIGKILL")
  await server.exited
  held.release()
  // exec starts a server again on its own, and follows the run there to its end.
  while (true) {
    const { value, done } = await deadline(reader.read(), DEADLINE, "answer after restart")
    if (done) break
    printed += new TextDecoder().decode(value)
  }
  expect({ code: await exec.exited, stderr: await new Response(exec.stderr).text() }).toEqual({ code: 0, stderr: "" })
  // What streamed before the crash stays, cut off; the answer follows on a line of its own.
  expect(printed).toMatch(/^one [a-z ]*\none two three four five six seven eight nine ten\n$/)
  const [conversation] = await conversationsOf(sigmaHome)
  expect((await transcriptOf(sigmaHome, conversation!.id)).slice(-2)).toEqual([
    "assistant: one two three four five six seven eight nine ten",
    "run_end: answered",
  ])
})

test("server-cannot-start: each sigma exec whose server cannot come back says why once, and finishes once a server starts", async () => {
  const sigmaHome = home()
  using held = hold()
  const env = await scriptEnv(sigmaHome, [
    { text: "one two three four five six seven eight nine ten", hold: held.path },
    { text: "one two three four five six seven eight nine ten", hold: held.path },
  ])
  const server = await serving(env)
  // Two clients wait at once, each starting servers that refuse, and all of them write to the home's one log.
  const execs = [sigma(["exec", "count"], env), sigma(["exec", "count"], env)].map((exec) => ({
    exec,
    stdout: exec.stdout.getReader(),
    stderr: exec.stderr.getReader(),
    printed: "",
    said: "",
  }))
  for (const each of execs) {
    while (!each.printed.includes("one")) {
      const { value, done } = await deadline(each.stdout.read(), DEADLINE, "first words printed")
      if (done) throw new Error(`exec ended before the server was killed: ${each.printed}`)
      each.printed += new TextDecoder().decode(value)
    }
  }
  const config = join(sigmaHome.dir, "config.toml")
  await Bun.write(config, "[providers.claude\n")
  server.kill("SIGKILL")
  await server.exited
  held.release()
  for (const each of execs) {
    while (!each.said.includes("\n")) {
      // A client whose server lost the home to the other client's waits up to 10 s for that one's socket before it
      // starts another and hears the refusal itself. A refusing server takes up to 4.7 s on a machine under load.
      const { value, done } = await deadline(each.stderr.read(), DEADLINE, "the refusal on stderr")
      if (done) throw new Error(`exec ended before saying why: ${each.said}`)
      each.said += new TextDecoder().decode(value)
    }
  }
  // Each sees several servers refuse, each refusal up to 4.7 s under load, inside DEADLINE.
  await deadline(
    new Promise<void>((resolve) => {
      const watcher = watch(sigmaHome.dir, () => {
        if (readFileSync(sigmaHome.log, "utf8").split("TOML Parse error").length - 1 >= 6) {
          watcher.close()
          resolve()
        }
      })
    }),
    DEADLINE,
    "six refusals in the home's log",
  )
  rmSync(config)
  for (const each of execs) {
    for (let read = await each.stdout.read(); !read.done; read = await each.stdout.read())
      each.printed += new TextDecoder().decode(read.value)
    for (let read = await each.stderr.read(); !read.done; read = await each.stderr.read())
      each.said += new TextDecoder().decode(read.value)
    expect({
      code: await each.exec.exited,
      said: each.said.split("\n").filter(Boolean),
      answered: each.printed.endsWith("one two three four five six seven eight nine ten\n"),
    }).toEqual({
      code: 0,
      said: [
        `sigma's server cannot start: ${sigmaHome.dir}/config.toml: TOML Parse error: Expected ']' to close a table header but found (0x0A)`,
      ],
      answered: true,
    })
  }
})

test("server-cannot-start: a sigma exec waiting for a server that refuses its config starts one at most once a second, and finishes once one starts", async () => {
  const sigmaHome = home()
  using held = hold()
  const env = await scriptEnv(sigmaHome, [
    { text: "one two three four five six seven eight nine ten", hold: held.path },
  ])
  const server = await serving(env)
  const exec = sigma(["exec", "count"], env)
  await untilPrinted(exec.stdout, "one", "first words printed")
  const config = join(sigmaHome.dir, "config.toml")
  await Bun.write(config, "[providers.claude\n")
  server.kill("SIGKILL")
  await server.exited
  held.release()
  // Each server the client starts writes its refusal to the home's log as it exits, and the client waits a second after
  // it before starting the next: the gap between two refusals is more than that second. A server that refuses takes
  // 0.6 s to start and exit on a quiet machine, and up to 4.7 s on one under load (100 starts at load average 30).
  // The home's log appears with the first refusal.
  const refusals = () =>
    existsSync(sigmaHome.log) ? readFileSync(sigmaHome.log, "utf8").split("TOML Parse error").length - 1 : 0
  const watcher = watch(sigmaHome.dir)
  const seen: Array<{ readonly count: number; readonly at: number }> = []
  await deadline(
    new Promise<void>((resolve) => {
      const check = () => {
        const count = refusals()
        // clock: times the client's own one-second wait between servers; load only lengthens the gap
        if (count !== seen.at(-1)?.count) seen.push({ count, at: performance.now() })
        if (seen.length >= 3) resolve()
      }
      watcher.on("change", check)
      check()
    }),
    DEADLINE,
    "three refusals in the home's log",
  ).finally(() => watcher.close())
  expect(seen.map(({ count }) => count - seen[0]!.count)).toEqual([0, 1, 2])
  expect(seen[2]!.at - seen[1]!.at).toBeGreaterThan(900)
  rmSync(config)
  await untilPrinted(exec.stdout, "ten", "the rest of the answer printed")
  expect(await deadline(exec.exited, DEADLINE, "sigma exec exited")).toBe(0)
})

/** Each tool result's text and whether it is an error. */
const toolResults = (entries: ReadonlyArray<{ kind: string; model?: ReadonlyArray<unknown> }>) =>
  entries
    .filter((entry) => entry.kind === "tool_result")
    .map((entry) => {
      const message = entry.model![0] as { content: Array<{ text?: string }>; isError: boolean }
      return { text: message.content.map((block) => block.text ?? "").join(""), isError: message.isError }
    })

test("crash-call: a call cut off by a crashed server is recorded as interrupted and the run carries on", async () => {
  const sigmaHome = home()
  const fifo = join(sigmaHome.dir, "started.fifo")
  const release = join(sigmaHome.dir, "release.fifo")
  expect(Bun.spawnSync(["mkfifo", fifo, release]).exitCode).toBe(0)
  // Opened at the end, so the call the kill orphaned exits with the test.
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(release, "r+")) }
  const first = await serving(
    await scriptEnv(sigmaHome, [{ tool: { name: "bash", input: { command: `echo ran > ${fifo}; cat ${release}` } } }]),
  )
  let client = await RawClient.connect(sigmaHome.socket)
  const conversation = (
    await client.call("conversation/start", { author: person("ada"), cwd: sigmaHome.dir, approvals: "auto" })
  ).result.conversation as string
  await submit(client, conversation, "go")
  expect(await deadline(readFile(fifo, "utf8"), DEADLINE, "the call started")).toBe("ran\n")
  first.kill("SIGKILL")
  await first.exited
  client.close()

  await serving(await scriptEnv(sigmaHome, [{ text: "picked up again" }]))
  client = await RawClient.connect(sigmaHome.socket)
  const view = watchView(client, conversation)
  await view.until(settled(1), DEADLINE)
  expect(toolResults(view.seen())).toEqual([
    { text: expect.stringContaining("Tool bash was interrupted and may have partially run"), isError: true },
  ])
  expect(transcript(view.seen()).slice(-2)).toEqual(["assistant: picked up again", "run_end: answered"])
  client.close()
})

/** Whether a process is alive and not a zombie waiting to be reaped. */
const running = (pid: number) => {
  const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)])
    .stdout.toString()
    .trim()
  return state !== "" && !state.startsWith("Z")
}

/** The output of the bash call running in the view, once it has printed a whole line. */
const runningOutput = (view: View) =>
  ((view.docs["live"] as { tools?: Array<{ output?: string }> } | undefined)?.tools ?? []).find((slot) =>
    slot.output?.endsWith("\n"),
  )?.output

test("crash-command-once: a command cut off by a crashed server is killed before the run resumes, so its rerun is the only copy", async () => {
  const sigmaHome = home()
  const release = join(sigmaHome.dir, "release.fifo")
  expect(Bun.spawnSync(["mkfifo", release]).exitCode).toBe(0)
  // Opened at the end, so whatever copy still waits exits with the test.
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(release, "r+")) }
  // Each copy prints its pid, then waits; the script calls it again after the restart, as a model would. The test
  // learns the pid from the call's live output, which the server commits only once it has the command in hand.
  const call = { tool: { name: "bash", input: { command: `echo $$; cat ${release}` } } }
  const first = await serving(await scriptEnv(sigmaHome, [call]))
  let client = await RawClient.connect(sigmaHome.socket)
  const conversation = (
    await client.call("conversation/start", { author: person("ada"), cwd: sigmaHome.dir, approvals: "auto" })
  ).result.conversation as string
  const cutOff = watchView(client, conversation)
  await submit(client, conversation, "go")
  await cutOff.until((watch) => runningOutput(watch.view()) !== undefined, DEADLINE)
  const before = Number(runningOutput(cutOff.view()))
  first.kill("SIGKILL")
  await first.exited
  client.close()
  expect(running(before)).toBe(true)

  await serving(await scriptEnv(sigmaHome, [call, { text: "ran it once" }]))
  client = await RawClient.connect(sigmaHome.socket)
  const view = watchView(client, conversation)
  // The view opens on the live output the crash left, so the rerun is the call that prints another pid.
  const rerun = (watch: ViewWatch) => Number(runningOutput(watch.view()) ?? before)
  await view.until((watch) => rerun(watch) !== before, DEADLINE)
  const after = rerun(view)
  expect(running(before)).toBe(false)
  closeSync(openSync(release, "w"))
  await view.until(settled(1), DEADLINE)
  expect(toolResults(view.seen())).toEqual([
    { text: expect.stringContaining("Tool bash was interrupted and may have partially run"), isError: true },
    { text: `${after}\n`, isError: false },
  ])
  expect(transcript(view.seen()).slice(-2)).toEqual(["assistant: ran it once", "run_end: answered"])
  client.close()
})

test("target-server-restart: a remote command cut off by a crashed server is gone before the restarted run calls again, and the call is committed as interrupted", async () => {
  using targets = new TestTargets()
  const work = targets.add("box")
  const sigmaHome = home()
  writeFileSync(join(sigmaHome.dir, "config.toml"), targets.configToml)
  const release = join(work, "release.fifo")
  expect(Bun.spawnSync(["mkfifo", release]).exitCode).toBe(0)
  await using _released = { [Symbol.asyncDispose]: async () => closeSync(openSync(release, "r+")) }
  // As in crash-command-once, each copy prints its pid on the target and waits.
  const call = { tool: { name: "bash", input: { command: `echo $$; cat ${release}` } } }
  const first = await serving(await scriptEnv(sigmaHome, [call]))
  let client = await RawClient.connect(sigmaHome.socket)
  const started = await client.call("conversation/start", {
    author: person("ada"),
    cwd: work,
    target: "box",
    approvals: "auto",
  })
  const conversation = started.result.conversation as string
  const cutOff = watchView(client, conversation)
  await submit(client, conversation, "go")
  await cutOff.until((watch) => runningOutput(watch.view()) !== undefined, DEADLINE)
  const before = Number(runningOutput(cutOff.view()))
  first.kill("SIGKILL")
  await first.exited
  client.close()

  await serving(await scriptEnv(sigmaHome, [call, { text: "ran it once" }]))
  client = await RawClient.connect(sigmaHome.socket)
  const view = watchView(client, conversation)
  const rerun = (watch: ViewWatch) => Number(runningOutput(watch.view()) ?? before)
  await view.until((watch) => rerun(watch) !== before, DEADLINE)
  const after = rerun(view)
  expect(running(before)).toBe(false)
  expect(running(after)).toBe(true)
  closeSync(openSync(release, "w"))
  await view.until(settled(1), DEADLINE)
  expect(toolResults(view.seen())).toEqual([
    { text: expect.stringContaining("Tool bash was interrupted and may have partially run"), isError: true },
    { text: `${after}\n`, isError: false },
  ])
  expect(transcript(view.seen()).slice(-2)).toEqual(["assistant: ran it once", "run_end: answered"])
  client.close()
})

test("crash-claude: a Claude subagent cut off by a crashed server ends interrupted, and nothing runs it on its own", async () => {
  using claude = new FakeClaude("subagent_working")
  const sigmaHome = home()
  const env = { ...(await scriptEnv(sigmaHome)), ...claude.options.env }
  const first = await serving(env)
  let client = await RawClient.connect(sigmaHome.socket)
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: sigmaHome.dir,
      provider: "claude",
      approvals: "auto",
    })
  ).result.conversation as string
  const parent = watchView(client, conversation)
  await parent.until(() => true)
  await submit(client, conversation, "go")
  await parent.until((watch) => watch.seen().some((entry) => entry.kind === "subagent"))
  const child = String(
    (parent.seen().find((entry) => entry.kind === "subagent")!.data as { conversation: number }).conversation,
  )
  const working = watchView(client, child)
  await working.until((watch) => toolResults(watch.seen()).length > 0)
  first.kill("SIGKILL")
  await first.exited
  client.close()

  await serving(env)
  client = await RawClient.connect(sigmaHome.socket)
  const resumed = watchView(client, conversation)
  await resumed.until(settled(1), DEADLINE)
  const after = watchView(client, child)
  await after.until((watch) => runEnds(watch.seen()).length > 0)
  expect(runEnds(after.seen()).map((end) => end.outcome)).toEqual(["interrupted"])
  // Claude Code is resumed and told its Agent call was cut off; it is not started again for the subagent.
  const [[told]] = claude.userTexts(1) as string[][]
  expect(claude.userTexts(1)).toEqual([[told]])
  expect(told).toContain(
    '<tool_result n="1" for="toolu_01FRRPpVEFf9Yhtae39dpsvM" status="interrupted">\ninterrupted; it may or may not have taken effect\n</tool_result>',
  )
  expect(claude.spawns()).toHaveLength(2)
  expect(transcript(resumed.seen()).slice(-2)).toEqual(["assistant: resumed ok", "run_end: answered"])
  client.close()
})

test("answer-author, author-launch: sigma exec acts as SIGMA_AUTHOR_ID and SIGMA_AUTHOR_NAME, else as USER, else as the system's user name", async () => {
  const sigmaHome = home()
  // Only what each case sets names its author.
  const {
    SIGMA_AUTHOR_ID: _id,
    SIGMA_AUTHOR_NAME: _name,
    ...env
  }: Record<string, string | undefined> = await scriptEnv(sigmaHome)
  const { USER: _, ...withoutUser } = env
  // The system's user name, as a process without USER is told it.
  const system = Bun.spawnSync(["bun", "-e", "console.log(require('node:os').userInfo().username)"], {
    env: withoutUser,
  })
    .stdout.toString()
    .trim()
  const launched = { SIGMA_AUTHOR_ID: "person:p-7k3f9m", SIGMA_AUTHOR_NAME: "Erika" }
  const cases = [
    { conversation: "launched", env: { ...env, ...launched }, author: { id: "person:p-7k3f9m", name: "Erika" } },
    { conversation: "by-user", env, author: { id: "ada", name: "ada" } },
    { conversation: "by-system", env: withoutUser, author: { id: system, name: system } },
  ]
  for (const each of cases)
    expect(await finished(sigma(["exec", "-c", each.conversation, "who am i"], each.env))).toMatchObject({ code: 0 })
  const client = await RawClient.connect(sigmaHome.socket)
  for (const each of cases) {
    const page = await client.call("conversation/entries", {
      conversation: each.conversation,
      order: "ascending",
      limit: 10,
    })
    const authors = (page.result.entries as Array<{ kind: string; data?: { author?: unknown } }>).flatMap((entry) =>
      entry.data?.author === undefined ? [] : [{ kind: entry.kind, author: entry.data.author }],
    )
    expect(authors, each.conversation).toEqual([
      { kind: "started", author: each.author },
      { kind: "input", author: each.author },
    ])
  }
  client.close()
})

test("job-command: a command started in the background that a server kill cut off reads cut off after the restart, told once, in a run its report starts", async () => {
  const sigmaHome = home()
  const command = "while [ ! -e never ]; do sleep 0.01; done"
  const first = await serving(
    await scriptEnv(sigmaHome, [
      { tool: { name: "bash", input: { command, background: true } } },
      { text: "started it" },
    ]),
  )
  const conversation = await (async () => {
    await using ada = await testClient(sigmaHome)
    const talk = await ada.start({ approvals: "auto" })
    await talk.say("run it in the background")
    await talk.until((timeline) => timeline.state.status === "idle" && timeline.state.jobs.length === 1, "the job")
    return talk.id
  })()
  first.kill("SIGKILL")
  await first.exited
  const second = await serving(await scriptEnv(sigmaHome, [{ text: "noted the cut" }]))
  await using bo = await testClient(sigmaHome, person("bo"))
  const cut = await bo
    .open(conversation)
    .until(
      (timeline) =>
        timeline.state.status === "idle" &&
        timeline.rows.some((row) => row._tag === "assistant" && row.text === "noted the cut"),
      "the run the cut-off report started",
    )
  expect(cut.rows.filter((row) => row._tag === "call")).toMatchObject([{ name: "bash", background: "cut off" }])
  const reports = cut.rows.filter((row) => row._tag === "inbound")
  expect(reports).toMatchObject([{ source: "job", name: command, status: "cut off" }])
  expect((reports[0] as { text: string }).text).toStartWith(
    `The background command "${command}" was cut off: the server restarted before it ended.\nFull output: `,
  )
  expect(cut.state.jobs).toEqual([])
  // A second restart tells it no more.
  second.kill("SIGKILL")
  await second.exited
  await serving(await scriptEnv(sigmaHome))
  await using cy = await testClient(sigmaHome, person("cy"))
  const again = await cy.open(conversation).until((timeline) => timeline.state.status === "idle", "the conversation")
  expect(again.rows.filter((row) => row._tag === "inbound")).toHaveLength(1)
})

test("claude-job-card: a background command cut off by a server stop reads cut off to a client of the next server, and the job's report says so", async () => {
  using claude = new FakeClaude("bash_background_cut_off")
  const sigmaHome = home()
  const env = { ...(await scriptEnv(sigmaHome)), ...claude.options.env }
  const first = await serving(env)
  const conversation = await (async () => {
    await using ada = await testClient(sigmaHome)
    const talk = await ada.start({ provider: "claude", approvals: "auto" })
    await talk.say(BACKGROUND_SLEEP)
    await talk.until((timeline) => timeline.state.status === "idle" && timeline.state.jobs.length === 1, "the job")
    return talk.id
  })()
  first.kill("SIGKILL")
  await first.exited
  await serving(env)
  await using bo = await testClient(sigmaHome, person("bo"))
  const cut = await bo
    .open(conversation)
    .until((timeline) => timeline.rows.some((row) => row._tag === "inbound"), "the job's report")
  expect(cut.rows.filter((row) => row._tag === "call")).toMatchObject([{ name: "Bash", background: "cut off" }])
  expect(cut.rows.filter((row) => row._tag === "inbound")).toMatchObject([
    {
      source: "job",
      name: "Sleep 600 seconds in background",
      status: "cut off",
      text: 'The background command "Sleep 600 seconds in background" was cut off: Claude Code ended before it did.',
    },
  ])
  expect(cut.state.jobs).toEqual([])
})
