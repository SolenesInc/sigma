import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const fixture = process.env.FAKE_CLAUDE_FIXTURE!
const dir = process.env.FAKE_CLAUDE_DIR!
const argv = process.argv.slice(2)
mkdirSync(dir, { recursive: true })

// A test's FakeClaude listens on log.sock to learn when a line is logged; without one, nothing listens.
const pings = await Bun.connect({ unix: join(dir, "log.sock"), socket: { data: () => undefined } }).catch(
  () => undefined,
)
pings?.unref()
const append = (entry: unknown) => {
  appendFileSync(join(dir, "log.ndjson"), `${JSON.stringify(entry)}\n`)
  pings?.write("\n")
}

/**
 * The variables this process started with that name Claude Code or this fake, or turn a Claude Code feature on or off;
 * the rest of the environment stays out of the log.
 */
const claudeEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /^(CLAUDE|AI_AGENT|FAKE_CLAUDE|ENABLE_|MCP_)/.test(name)),
  )

if (argv[0] === "auth") {
  append({ auth: argv.slice(1), env: claudeEnv() })
  if (process.env.FAKE_CLAUDE_AUTH_ASKS) {
    process.stdout.write("fake claude asks for a code: ")
    for await (const line of console) {
      append({ authAnswer: line })
      process.exit(0)
    }
  } else if (process.env.FAKE_CLAUDE_AUTH_WAITS) {
    process.stdout.write(`fake claude ${argv.join(" ")} waiting\n`)
    process.on("SIGTERM", () => {
      append({ authEnded: "SIGTERM" })
      process.exit(143)
    })
    // clock: keeps the fake process alive until it is killed
    setInterval(() => undefined, 1 << 30)
    await new Promise<never>(() => undefined)
  } else {
    process.stdout.write(`fake claude ${argv.join(" ")} done\n`)
    process.exit(0)
  }
}

// The account probe keeps no session; an ephemeral run keeps none either, but has no tools, and plays as a spawn.
const isProbe = (args: ReadonlyArray<string>) => args.includes("--no-session-persistence") && !args.includes("--tools=")
const probe = isProbe(argv)

const counterFile = join(dir, probe ? "probes" : "spawns")
const spawn = Number(readFileSync(counterFile, { encoding: "utf8", flag: "a+" }) || "0")
writeFileSync(counterFile, String(spawn + 1))

const log = (entry: unknown) => append(probe ? { probe: spawn, ...(entry as object) } : { spawn, ...(entry as object) })
log({
  argv,
  cwd: process.cwd(),
  rootConversation: process.env.SIGMA_ROOT_CONVERSATION,
  env: claudeEnv(),
  pid: process.pid,
})
process.on("SIGTERM", () => {
  log({ exited: "SIGTERM" })
  process.exit(143)
})

const segments: Array<Array<any>> = []
let playing = false
for (const line of readFileSync(fixture, "utf8").split("\n")) {
  if (line.trim() === "") continue
  const parsed = JSON.parse(line)
  if (parsed.type === "expect_outbound" && parsed.frame.argv) {
    playing = isProbe(parsed.frame.argv) === probe
    if (playing) segments.push([])
  } else if (parsed.type !== "transcript_start" && playing) segments.at(-1)?.push(parsed)
}

const flag = (name: string) => {
  const joined = argv.find((arg) => arg.startsWith(`${name}=`))
  if (joined) return joined.slice(name.length + 1)
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const bound = new Map<string, string>([
  ["<session>", flag("--session-id") ?? flag("--resume") ?? crypto.randomUUID()],
  ["<workspace>", process.cwd()],
])

// Claude Code keeps a session by its config folder and its working folder (`<config>/projects/<escaped cwd>`), so a
// resume or a fork finds the session only where it was made. The fake keeps that record in its own folder, never the
// person's, and logs whether a resumed session was there.
if (!probe) {
  const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")
  const sessions = join(dir, "sessions", createHash("sha256").update(`${config}\0${process.cwd()}`).digest("hex"))
  mkdirSync(sessions, { recursive: true })
  const resumed = flag("--resume")
  if (resumed !== undefined) log({ resumed, found: existsSync(join(sessions, resumed)) })
  writeFileSync(join(sessions, bound.get("<session>")!), "")
}

let nextPlaceholder = 1
const bind = (value: string) => bound.set(`<sigma:${nextPlaceholder++}>`, value)
const substitute = (frame: unknown) =>
  JSON.parse(
    JSON.stringify(frame).replace(
      /<session>|<workspace>|<sigma:\d+>/g,
      (placeholder) => bound.get(placeholder) ?? placeholder,
    ),
  )

// A test can hold the recording before the first frame of a subtype, such as a background job's `task_notification`,
// or before the result of a call, by the call's ID, as time a real job takes, until it sends this process SIGUSR1.
const holdBefore = process.env.FAKE_CLAUDE_HOLD_BEFORE
let held = false
const released = new Promise<void>((resolve) => process.on("SIGUSR1", () => resolve()))

// A test can have the process go on from a call's approval only once sigma's interrupt reached it, as when a stop lands
// right after the answer: what it says as it goes on is then on its way while the stop waits for it.
const goOnAtInterrupt = process.env.FAKE_CLAUDE_GO_ON_AT_INTERRUPT !== undefined

const inbound: Array<any> = []
let wake: (() => void) | undefined
let ended = false
let closeStdin!: () => void
const stdinClosed = new Promise<void>((resolve) => (closeStdin = resolve))
void (async () => {
  let buffer = ""
  for await (const chunk of Bun.stdin.stream()) {
    buffer += new TextDecoder().decode(chunk)
    let newline: number
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line.trim() !== "") inbound.push(JSON.parse(line))
      wake?.()
    }
  }
  ended = true
  closeStdin()
  wake?.()
})()

const write = (frame: unknown) => process.stdout.write(`${JSON.stringify(frame)}\n`)

const receive = async (wanted: (frame: any) => boolean) => {
  while (true) {
    const index = inbound.findIndex(wanted)
    if (index >= 0) return inbound.splice(index, 1)[0]
    const stray = inbound.findIndex((frame) => frame.type === "control_request")
    if (stray >= 0) {
      const request = inbound.splice(stray, 1)[0]
      log({ received: request })
      write({
        type: "control_response",
        response: { subtype: "success", request_id: request.request_id, response: {} },
      })
      continue
    }
    if (ended) {
      log({ exited: "stdin closed" })
      process.exit(0)
    }
    await new Promise<void>((resolve) => (wake = resolve))
  }
}

const interrupted = async () => {
  while (!ended && !inbound.some((frame) => frame.type === "control_request" && frame.request?.subtype === "interrupt"))
    await new Promise<void>((resolve) => (wake = resolve))
}

const skippedHooks = new Set<string>()
const hookRequests = new Set<string>()
const callbacks = new Map<string, string>()
const asked = new Map<string, string>()
for (const step of segments[spawn] ?? []) {
  const frame = step.frame
  if (step.type === "expect_outbound") {
    if (frame.type === "control_request" && frame.request?.subtype === "initialize") {
      const request = await receive((f) => f.type === "control_request" && f.request?.subtype === "initialize")
      bind(request.request_id)
      log({ initialize: request.request })
      for (const [event, matchers] of Object.entries<any>(request.request.hooks ?? {}))
        callbacks.set(event, matchers[0].hookCallbackIds[0])
    } else if (frame.type === "control_request") {
      const request = await receive((f) => f.type === "control_request" && f.request?.subtype === frame.request.subtype)
      bind(request.request_id)
      log({ received: request })
    } else if (frame.type === "user") {
      const message = await receive((f) => f.type === "user")
      bind(message.uuid)
      log({ received: message })
    } else if (frame.type === "control_response") {
      if (skippedHooks.has(frame.response.request_id)) continue
      const answering = substitute(frame).response.request_id
      log({
        received: await receive((f) => f.type === "control_response" && f.response?.request_id === answering),
        answered: asked.get(answering),
      })
      if (goOnAtInterrupt && asked.get(answering) === "can_use_tool") await interrupted()
    }
  } else if (step.type === "exit") {
    // The process dies here, as a crashed Claude Code does, once what it wrote is out.
    log({ exited: `exit ${step.code}` })
    await new Promise<void>((resolve) => process.stdout.write("", () => resolve()))
    process.exit(step.code)
  } else if (step.type === "emit_inbound") {
    const resultOf = frame.type === "user" ? frame.message?.content?.[0]?.tool_use_id : undefined
    if (!held && holdBefore !== undefined && (frame.subtype === holdBefore || resultOf === holdBefore)) {
      held = true
      log({ held: holdBefore })
      await Promise.race([released, stdinClosed])
      // Claude Code ends when its input does, also in the middle of a turn.
      if (ended) {
        log({ exited: "stdin closed" })
        process.exit(0)
      }
    }
    if (frame.type === "control_request") asked.set(frame.request_id, frame.request.subtype)
    if (frame.type === "control_request" && frame.request?.subtype === "hook_callback") {
      hookRequests.add(frame.request_id)
      const callback = callbacks.get(frame.request.input.hook_event_name)
      if (callback === undefined) skippedHooks.add(frame.request_id)
      else write(substitute({ ...frame, request: { ...frame.request, callback_id: callback } }))
      continue
    }
    if (frame.type === "control_response" && hookRequests.has(frame.response?.request_id)) continue
    write(substitute(frame))
  }
}
await receive(() => false)
