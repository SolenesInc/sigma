#!/usr/bin/env bun
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { join, resolve } from "node:path"
import * as Net from "node:net"
import { applyImmutable, type Op } from "../../../packages/delta/src/delta/index.ts"
import { bundledExecutable } from "../../../packages/claude/src/process.ts"
import { homeAt } from "../../../packages/sigma/src/home.ts"
import { type Approval, type Conversation, testClient } from "../../../packages/sigma/test/support/client.ts"
import { signIn } from "../../../packages/sigma/test/support/openai.ts"
import { timelineText } from "../../../packages/sigma/test/support/timeline-text.ts"

const REPO = resolve(import.meta.dir, "../../..")
const MAIN = join(REPO, "packages/sigma/src/main.ts")
const ROOT = "/tmp/sigma-verify"
/** The ChatGPT sign-in this machine keeps for verification, shared by every checkout and outside /tmp so a reboot keeps it. */
const KEPT_OPENAI = join(homedir(), ".local/state/sigma-verify/openai.json")
const COLS = "100"
const ROWS = "30"

const usage = `usage: drive.ts <run> <command> [args]

  up [--script steps.json] [--fake-openai fixture,...] [--openai-refreshes N] [--openai-signed-out]
     [--fake-claude fixture | --real-claude] [--fake-agy fixture | --real-agy]
     [--openai-kept | --openai-auth file]
                                   make the run's home and evidence folders. --fake-openai serves a
                                   fake ChatGPT replaying fixtures/openai/<fixture>.ndjson in order,
                                   signed in unless --openai-signed-out, granting N token refreshes.
                                   claude is a fake replaying fixtures/claude/<fixture>.ndjson, by
                                   default models (signed in, no turns); --real-claude runs the
                                   SDK's bundled Claude Code with your own login and without your
                                   ~/.claude/settings.json. agy is a fake replaying
                                   fixtures/agy/<fixture>.ndjson, by default models (signed in, no
                                   turns); --real-agy runs the agy on your PATH with your own sign-in,
                                   in its default permission mode. --openai-auth copies a real
                                   ChatGPT sign-in in, and down writes it back if a refresh rotated it;
                                   one run holds a sign-in at a time. --openai-kept is
                                   --openai-auth ${KEPT_OPENAI}.
  keep-openai                      keep the run's ChatGPT sign-in as the machine's, for --openai-kept
  doctor                           is this run's instance worth driving?
  sigma <args...>                  run the sigma CLI against the run's home
  serve [sigma serve args...]      start the run's server in the foreground of a tmux window,
                                   e.g. serve --read-only, or --restart to replace the running one
  fake-mcp <name> [header=value...]
                                   serve a fake MCP server with echo, always loaded, and wait, deferred and
                                   never answered, and register it with the running server as <name>, with
                                   these headers, while its window runs;
                                   each request it receives goes to evidence/fake-mcp-<name>.ndjson
  fake-mcp-stop <name>             close that window, which ends the registration
  client                           keep a client connected to the running server in a tmux window, one watch
                                   open, as an open TUI did: the server does not exit at idle while it runs
  client-stop                      close that window; the server exits 30 s after it goes idle
  kill-server                      SIGKILL the server that holds the run's home lock
  rpc <method> [params-json] [--timeout MS]
                                   one raw JSON-RPC call over the run's socket (5 s)
  watch <conversation> [--since N] [--submit TEXT] [--until TAG] [--timeout MS] [--save NAME]
                                   watch the conversation's view and print the view, then each change,
                                   as one JSON line; --from N starts its window at entry N; --submit
                                   sends TEXT as ada once the view arrives; --until run_end or an entry
                                   kind returns once a change brings such an entry, and without it
                                   watch returns after a second with no change
  watch-auth [--until PHASE] [--timeout MS] [--save NAME]
                                   follow every sign-in and print each state as one JSON line;
                                   --until returns once a state reaches PHASE, such as waiting
  watch-status [conversation] [--until STATUS] [--timeout MS] [--save NAME]
                                   follow the status of every tree and print each as one JSON line;
                                   --until returns once the conversation's tree reaches STATUS
  say <conversation> <text> [--steer]
                                   send text as ada; --steer enters the working run at its next step
  allow <conversation> [--timeout MS]
                                   answer the conversation's oldest approval yes as ada, once there is one, and
                                   print which
  deny <conversation> [--timeout MS]
                                   answer it no
  interrupt <conversation>         stop the conversation's run as ada
  timeline <conversation> [--until idle|waiting|working] [--shows TEXT] [--unfolded] [--json] [--timeout MS]
           [--save NAME]
                                   print the conversation's timeline as a client holds it: its rows and its
                                   state; --until waits for that status first and --shows until its print
                                   shows TEXT, --unfolded shows each call of the work rows, --json prints the
                                   timeline itself
  idle [--seconds N]               measure the TUI's and server's CPU time over N seconds (10)
  tui start [sigma args...]        open the TUI in a ${COLS}x${ROWS} tmux pane
  tui type <text>                  type literal text into the TUI
  tui paste <text>                 paste text into the TUI as a terminal does, as when a file is dropped on it
  tui key <key...>                 press tmux keys: Enter, Escape, Tab, C-y, C-n, C-c, C-j, C-l, Up, Down, Left, Right
  tui wait <text> [--gone] [--timeout MS]
                                   wait until the screen shows (or stops showing) text
  tui screen [NAME]                print the screen; with NAME, save it as evidence
  tui stop                         press ^C, wait for the TUI to exit, print what it left in the terminal
  down                             stop everything this run started; keep the evidence`

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

const [run, command, ...args] = process.argv.slice(2)
if (!run || !command) fail(usage)
if (!/^[a-z0-9-]{1,24}$/.test(run!)) fail("run ids are 1-24 characters of a-z, 0-9 and -")

const dir = join(ROOT, run!)
const home = join(dir, "home")
const evidence = join(dir, "evidence")
const scriptPath = join(dir, "script.json")
const socket = join(home, "sigma.sock")
const lock = join(home, "sigma.lock")
const tmuxServer = `sigma-verify-${run}`
const openaiPort = join(dir, "fake-openai.port")
const claudeFixture = join(dir, "fake-claude.ndjson")
const realClaude = join(dir, "real-claude")
const agyFixture = join(dir, "fake-agy.ndjson")
const realAgy = join(dir, "real-agy")
const openaiAuth = join(home, "auth", "openai.json")
const openaiAuthSource = join(dir, "openai-auth.source")
const FIXTURES = join(REPO, "fixtures")

const fakes = (): Record<string, string> => ({
  ...(existsSync(openaiPort) ? { SIGMA_OPENAI_URL: `http://127.0.0.1:${readFileSync(openaiPort, "utf8")}` } : {}),
  ...(existsSync(claudeFixture)
    ? {
        SIGMA_CLAUDE: join(REPO, "packages/sigma/test/support/fake-claude"),
        FAKE_CLAUDE_FIXTURE: claudeFixture,
        FAKE_CLAUDE_DIR: join(evidence, "fake-claude"),
      }
    : {}),
  ...(existsSync(realClaude) ? { SIGMA_CLAUDE: realClaude } : {}),
  // Without --real-agy, the built-in agy provider is the fake, so no run reaches a real agy unasked.
  ...(existsSync(agyFixture)
    ? {
        SIGMA_AGY: join(REPO, "packages/sigma/test/support/fake-agy"),
        FAKE_AGY_FIXTURE: agyFixture,
        FAKE_AGY_DIR: join(evidence, "fake-agy"),
      }
    : {}),
  ...(existsSync(realAgy) ? { SIGMA_AGY: realAgy } : {}),
})

/**
 * A `claude` that runs the SDK's bundled Claude Code, as a person's sigma does, without the person's own settings: their
 * `defaultMode` and allow rules would run calls a step waits to see asked about, and Claude Code withdraws a question
 * one of them answers. The sign-in is not a setting, so it stays. Sigma's own `--setting-sources` comes first in the
 * arguments, and the last one counts. A remote-hands process (`--strict-mcp-config`) reads no settings already, and keeps
 * that.
 *
 * It runs as the person's own `USER`, not the run's `ada`: on macOS Claude Code finds its sign-in in the keychain by
 * `USER`, and under another name it signs in without the subscription and writes only 5-minute prompt cache.
 */
const writeRealClaude = () => {
  const bundled = bundledExecutable()
  // `claude auth ...` takes no --setting-sources; signing in and out runs as the person's own Claude Code does.
  writeFileSync(
    realClaude,
    `#!/bin/sh\nexport USER='${userInfo().username}'\n[ "$1" = auth ] && exec '${bundled}' "$@"\ncase " $* " in *" --strict-mcp-config "*) exec '${bundled}' "$@" ;; esac\nexec '${bundled}' "$@" --setting-sources=project\n`,
  )
  chmodSync(realClaude, 0o755)
}

const env = (): Record<string, string> => ({
  ...(process.env as Record<string, string>),
  SIGMA_HOME: home,
  SIGMA_MODEL_SCRIPT: existsSync(scriptPath) ? scriptPath : "",
  USER: "ada",
  TERM: "xterm-256color",
  ...fakes(),
})

const record = (line: string) => {
  mkdirSync(evidence, { recursive: true })
  appendFileSync(join(evidence, "steps.log"), `${new Date().toISOString()} ${line}\n`)
}

const save = (name: string, content: string) => {
  const path = join(evidence, name)
  writeFileSync(path, content)
  record(`saved ${path}`)
  return path
}

// Concurrent commands in one run each claim their own number: the exclusive
// create fails for a name another command already took, and the next one is tried.
const saveNumbered = (suffix: string, content: string) => {
  mkdirSync(evidence, { recursive: true })
  for (let n = readFileSync(join(evidence, "steps.log"), "utf8").split("\n").length; ; n++) {
    const path = join(evidence, `${String(n).padStart(3, "0")}-${suffix}`)
    try {
      writeFileSync(path, content, { flag: "wx" })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue
      throw error
    }
    record(`saved ${path}`)
    return path
  }
}

const flag = (name: string) => {
  const at = args.indexOf(name)
  if (at < 0) return undefined
  const value = args[at + 1]
  args.splice(at, 2)
  return value
}

/** A flag's milliseconds, or `fallback` when it is not given. */
const msFlag = (name: string, fallback: number) => {
  if (!args.includes(name)) return fallback
  const value = flag(name)
  const ms = Number(value)
  if (!Number.isFinite(ms) || ms <= 0) fail(`${name} takes milliseconds, not ${value ?? "nothing"}`)
  return ms
}

const switchOn = (name: string) => {
  const at = args.indexOf(name)
  if (at >= 0) args.splice(at, 1)
  return at >= 0
}

// A refresh rotates a ChatGPT sign-in's token, so two runs on one sign-in would sign each other out.
// The run that copies a sign-in in holds `<sign-in>.lease` until its down; a lease whose run is gone is stale.
const leaseOf = (signIn: string) => `${signIn}.lease`

const holdSignIn = (signIn: string) => {
  const lease = leaseOf(signIn)
  for (;;) {
    try {
      writeFileSync(lease, dir, { flag: "wx", mode: 0o600 })
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    const holder = readFileSync(lease, "utf8")
    if (holder === dir) return
    if (existsSync(join(holder, "home")))
      fail(
        `the ChatGPT sign-in ${signIn} is held by the run at ${holder} until its down; a second run on it would rotate its token from under the first. Run this step after that run's down.`,
      )
    rmSync(lease, { force: true })
  }
}

const releaseSignIn = (signIn: string) => {
  const lease = leaseOf(signIn)
  if (existsSync(lease) && readFileSync(lease, "utf8") === dir) rmSync(lease, { force: true })
}

const requireUp = () => {
  if (!existsSync(home)) fail(`run ${run} is not up: drive.ts ${run} up`)
}

const sh = (cmd: Array<string>, options: { env?: Record<string, string> } = {}) => {
  const result = Bun.spawnSync(cmd, { env: options.env ?? env(), stdout: "pipe", stderr: "pipe" })
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

const tmux = (...rest: Array<string>) => sh(["tmux", "-L", tmuxServer, ...rest])

const TUI = "sigma:tui"

const tuiOpen = () => tmux("list-windows", "-t", "sigma", "-F", "#{window_name}").stdout.split("\n").includes("tui")

const lockOwner = () => {
  const pid = sh(["lsof", "-t", lock]).stdout.trim().split("\n")[0]
  if (!pid) return undefined
  return { pid: Number(pid), command: sh(["ps", "-o", "command=", "-p", pid]).stdout.trim() }
}

interface Reply {
  readonly result?: unknown
  readonly error?: unknown
}

const connect = () => {
  if (!existsSync(socket)) fail(`no server listens on ${socket}: drive.ts ${run} serve`)
  return new Promise<Net.Socket>((resolveSocket, reject) => {
    const client = Net.connect(socket)
    client.once("error", reject)
    client.once("connect", () => resolveSocket(client))
  })
}

const lines = (client: Net.Socket, onMessage: (message: any) => void) => {
  let buffer = ""
  client.setEncoding("utf8")
  client.on("data", (data: string) => {
    buffer += data
    let newline: number
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line) onMessage(JSON.parse(line))
    }
  })
}

const call = async (method: string, params?: unknown, ms = 5000): Promise<Reply> => {
  const client = await connect()
  try {
    return await new Promise<Reply>((resolveReply, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} got no reply in ${ms}ms`)), ms)
      lines(client, (message) => {
        if (message.id !== 1) return
        clearTimeout(timer)
        resolveReply(message)
      })
      client.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n")
    })
  } finally {
    client.destroy()
  }
}

const openWindow = (name: string, command: Array<string>) => {
  if (tmux("has-session", "-t", "sigma").code !== 0) {
    const session = tmux("-f", "/dev/null", "new-session", "-d", "-s", "sigma", "-n", "idle", "-x", COLS, "-y", ROWS)
    if (session.code !== 0) fail(`tmux could not start: ${session.stderr}`)
    tmux("set-option", "-g", "remain-on-exit", "on")
  }
  const environment = Object.entries(env()).map(([key, value]) => `${key}=${value}`)
  const window = tmux(
    "new-window",
    "-d",
    "-t",
    "sigma",
    "-n",
    name,
    "-c",
    REPO,
    "--",
    "env",
    ...environment,
    ...command,
  )
  if (window.code !== 0) fail(`tmux could not open ${name}: ${window.stderr}`)
  tmux("resize-window", "-t", `sigma:${name}`, "-x", COLS, "-y", ROWS)
}

const tuiPid = () => {
  if (!tuiOpen() || paneState().dead) return undefined
  return Number(tmux("display-message", "-p", "-t", TUI, "#{pane_pid}").stdout.trim())
}

const cpuSeconds = (pid: number) => {
  if (process.platform === "linux") {
    const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")
    return (Number(fields[11]) + Number(fields[12])) / 100
  }
  const [minutes, rest] = sh(["ps", "-o", "time=", "-p", String(pid)])
    .stdout.trim()
    .split(":")
  return Number(minutes) * 60 + Number(rest)
}

const screen = () => tmux("capture-pane", "-p", "-t", TUI).stdout

const paneState = () => {
  const [dead, status] = tmux("display-message", "-p", "-t", TUI, "#{pane_dead} #{pane_dead_status}")
    .stdout.trim()
    .split(" ")
  return { dead: dead === "1", status }
}

const until = async (check: () => boolean, ms: number) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return true
    await Bun.sleep(100)
  }
  return check()
}

const follow = async (
  what: string,
  method: string,
  reached: (seen: { item: any; until: string; conversation: string | undefined }) => boolean,
) => {
  requireUp()
  const until = flag("--until")
  const ms = msFlag("--timeout", 10_000)
  const name = flag("--save")
  const conversation = args[0]
  record(`${what}${conversation ? ` ${conversation}` : ""}${until ? ` until ${until}` : ""}`)
  const out: Array<string> = []
  const client = await connect()
  const done = Promise.withResolvers<boolean>()
  let quiet: ReturnType<typeof setTimeout> | undefined
  const settleAfterQuiet = () => {
    if (until !== undefined) return
    clearTimeout(quiet)
    quiet = setTimeout(() => done.resolve(true), 1000)
  }
  settleAfterQuiet()
  lines(client, (message) => {
    if (message.id !== 1) return
    if (!message.chunk) {
      out.push(JSON.stringify(message))
      console.log(out.at(-1))
      return done.resolve(until === undefined)
    }
    for (const item of message.result) {
      out.push(JSON.stringify(item))
      console.log(out.at(-1))
      if (until !== undefined && reached({ item, until, conversation })) done.resolve(true)
    }
    settleAfterQuiet()
    client.write(JSON.stringify({ jsonrpc: "2.0", method: "@effect/rpc/Ack", params: { requestId: 1 } }) + "\n")
  })
  client.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method }) + "\n")
  const timer = setTimeout(() => done.resolve(until === undefined), ms)
  const met = await done.promise
  clearTimeout(timer)
  clearTimeout(quiet)
  client.destroy()
  if (name) save(`${name}.ndjson`, out.join("\n") + "\n")
  if (!met) fail(`nothing reached ${until} in ${ms}ms`)
}

const fixture = (provider: string, name: string) => {
  const path = existsSync(name) ? name : join(FIXTURES, provider, `${name}.ndjson`)
  return existsSync(path) ? path : fail(`no ${provider} fixture ${name}: see ${join(FIXTURES, provider)}`)
}

const freePort = () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port
  probe.stop(true)
  return port
}

const fakeOpenAi = async (fixtures: ReadonlyArray<string>, refreshes: string, signedOut: boolean) => {
  if (existsSync(openaiPort)) fail(`run ${run} already has a fake ChatGPT; drive.ts ${run} down first`)
  for (const name of fixtures) fixture("openai", name)
  writeFileSync(openaiPort, String(freePort()))
  if (!signedOut) await signIn({ dir: home } as Parameters<typeof signIn>[0])
  const log = join(evidence, "fake-openai.ndjson")
  rmSync(log, { force: true })
  openWindow("fake-openai", [
    join(import.meta.dir, "fake-openai.ts"),
    readFileSync(openaiPort, "utf8"),
    log,
    refreshes,
    ...fixtures,
  ])
  const listening = () => tmux("capture-pane", "-p", "-t", "sigma:fake-openai").stdout.includes("fake ChatGPT on")
  if (!(await until(listening, 10_000)))
    fail(`the fake ChatGPT did not start:\n${tmux("capture-pane", "-p", "-t", "sigma:fake-openai").stdout}`)
  record(`fake ChatGPT replays ${fixtures.join(", ")}; requests go to ${log}`)
}

const describeFakes = () => {
  if (existsSync(openaiPort))
    console.log(
      `openai   fake ChatGPT on port ${readFileSync(openaiPort, "utf8")}; requests in ${join(evidence, "fake-openai.ndjson")}`,
    )
  if (existsSync(claudeFixture))
    console.log(`claude   fake claude; what sigma sent it in ${join(evidence, "fake-claude", "log.ndjson")}`)
  else if (existsSync(realClaude))
    console.log("claude   the SDK's bundled Claude Code, with your own login and without your settings")
  if (existsSync(agyFixture))
    console.log(`agy      fake agy; what sigma sent it in ${join(evidence, "fake-agy", "log.ndjson")}`)
  else if (existsSync(realAgy)) console.log("agy      the agy on your PATH, with your own sign-in")
  if (existsSync(openaiAuthSource))
    console.log(`openai   real sign-in from ${readFileSync(openaiAuthSource, "utf8")}, written back by down`)
}

const RUN_END = "sigma.run_end"

/** `watch`: the conversation's view, then each change, applied as a client keeps it. */
const watchView = async () => {
  const from = flag("--from")
  const untilKind = flag("--until")
  const ms = msFlag("--timeout", 10_000)
  const name = flag("--save")
  const submit = flag("--submit")
  const [conversation] = args
  if (!conversation) fail(usage)
  const kind = untilKind === "run_end" ? RUN_END : untilKind
  record(
    `watch ${conversation}${from ? ` from ${from}` : ""}${submit ? ` submit ${JSON.stringify(submit)}` : ""}${untilKind ? ` until ${untilKind}` : ""}`,
  )
  const out: Array<string> = []
  const client = await connect()
  const done = Promise.withResolvers<boolean>()
  let quiet: ReturnType<typeof setTimeout> | undefined
  const settleAfterQuiet = () => {
    if (kind !== undefined) return
    clearTimeout(quiet)
    quiet = setTimeout(() => done.resolve(true), 1000)
  }
  let view: any
  const held = new Set<number>()
  let submitted = submit === undefined
  lines(client, (message) => {
    if (message.id === 2) {
      out.push(JSON.stringify(message))
      return console.log(out.at(-1))
    }
    if (message.id !== 1) return
    if (!message.chunk) {
      out.push(JSON.stringify(message))
      console.log(out.at(-1))
      return done.resolve(kind === undefined)
    }
    for (const item of message.result) {
      out.push(JSON.stringify(item))
      console.log(out.at(-1))
      const first = item._tag === "view"
      view = first ? item.view : applyImmutable(view, item.ops as Array<Op>)
      for (const entry of view.entries) {
        if (!first && !held.has(entry.id) && entry.kind === kind) done.resolve(true)
        held.add(entry.id)
      }
    }
    settleAfterQuiet()
    if (!submitted) {
      submitted = true
      const params = { conversation, requestId: crypto.randomUUID(), author: { id: "ada", name: "ada" }, text: submit }
      client.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "conversation/submit", params }) + "\n")
    }
    client.write(JSON.stringify({ jsonrpc: "2.0", method: "@effect/rpc/Ack", params: { requestId: 1 } }) + "\n")
  })
  const window = from === undefined ? {} : { window: { from: Number(from) } }
  client.write(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "conversation/watch", params: { conversation, ...window } }) + "\n",
  )
  const timer = setTimeout(() => done.resolve(kind === undefined), ms)
  const met = await done.promise
  clearTimeout(timer)
  clearTimeout(quiet)
  client.destroy()
  if (name) save(`${name}.ndjson`, out.join("\n") + "\n")
  if (!met) fail(`no ${untilKind} entry arrived in ${ms}ms`)
}

/** Runs `act` on the run's conversation `id` as the test client holds it, acting as ada. */
const asAda = async (id: string | undefined, act: (talk: Conversation) => Promise<void>) => {
  requireUp()
  if (id === undefined) fail(usage)
  if (!existsSync(socket)) fail(`no server listens on ${socket}: drive.ts ${run} serve`)
  // The author the README's conversation/start and the TUI use, so a person's rows and prompts are one author's.
  const ada = await testClient(homeAt(home), { id: "ada", name: "ada" }).catch((error: Error) =>
    fail(`no server answers on ${socket} (${error.message}): drive.ts ${run} serve`),
  )
  try {
    await act(ada.open(id!))
  } catch (error) {
    fail((error as Error).message)
  } finally {
    ada.close()
  }
}

/** Answers the conversation's oldest approval, as ^Y or ^N did in the TUI, once one waits. */
const answer = async (allow: boolean) => {
  const ms = msFlag("--timeout", 10_000)
  const [id] = args
  await asAda(id, async (talk) => {
    const approval: Approval = (await talk.until((now) => now.state.approvals.length > 0, "an approval", ms)).state
      .approvals[0]!
    await (allow ? talk.allow(approval) : talk.deny(approval))
    const what = approval.subject === undefined ? approval.name : `${approval.name}(${approval.subject})`
    record(`${allow ? "allow" : "deny"} ${id} approval ${approval.approval} ${what}`)
    console.log(`${allow ? "allowed" : "denied"} approval ${approval.approval}: ${what}`)
  })
}

const commands: Record<string, () => Promise<void> | void> = {
  up: async () => {
    const script = flag("--script")
    const openai = flag("--fake-openai")?.split(",")
    const refreshes = flag("--openai-refreshes") ?? "0"
    const signedOut = switchOn("--openai-signed-out")
    const auth = switchOn("--openai-kept") ? KEPT_OPENAI : flag("--openai-auth")
    const real = switchOn("--real-claude")
    const fakeClaude = flag("--fake-claude")
    if (real && fakeClaude) fail("--real-claude and --fake-claude exclude each other")
    const wantsRealAgy = switchOn("--real-agy")
    const fakeAgy = flag("--fake-agy")
    if (wantsRealAgy && fakeAgy) fail("--real-agy and --fake-agy exclude each other")
    const claude = real ? undefined : (fakeClaude ?? "models")
    if (auth && openai) fail("--openai-auth is a real sign-in; --fake-openai needs none")
    if (!/^\d+$/.test(refreshes)) fail("--openai-refreshes takes a count")
    mkdirSync(home, { recursive: true, mode: 0o700 })
    mkdirSync(evidence, { recursive: true })
    if (script) writeFileSync(scriptPath, readFileSync(script))
    record(`up home=${home}${script ? ` script=${script}` : ""}`)
    if (claude) {
      rmSync(realClaude, { force: true })
      writeFileSync(claudeFixture, readFileSync(fixture("claude", claude)))
      rmSync(join(evidence, "fake-claude"), { recursive: true, force: true })
      record(`fake claude replays ${claude}`)
    } else {
      rmSync(claudeFixture, { force: true })
      writeRealClaude()
      record("claude is the SDK's bundled Claude Code, with your login and without your settings")
    }
    if (wantsRealAgy) {
      rmSync(agyFixture, { force: true })
      // agy keeps its sign-in by the person's own USER, not the run's `ada`.
      const agy = sh(["which", "agy"]).stdout.trim() || fail("no agy on your PATH")
      writeFileSync(realAgy, `#!/bin/sh\nexport USER='${userInfo().username}'\nexec '${agy}' "$@"\n`)
      chmodSync(realAgy, 0o755)
      record("agy is the agy on your PATH, with your own sign-in")
    } else {
      rmSync(realAgy, { force: true })
      writeFileSync(agyFixture, readFileSync(fixture("agy", fakeAgy ?? "models")))
      rmSync(join(evidence, "fake-agy"), { recursive: true, force: true })
      record(`fake agy replays ${fakeAgy ?? "models"}`)
    }
    if (auth) {
      if (resolve(auth).startsWith(resolve(homedir(), ".sigma") + "/"))
        fail("copy a sign-in kept for verification, not the production ~/.sigma's: a refresh here would rotate it")
      if (!existsSync(auth))
        fail(
          auth === KEPT_OPENAI
            ? `no ChatGPT sign-in is kept on this machine (${KEPT_OPENAI}); sign one in once, as the skill's Real accounts says, then drive.ts <run> keep-openai`
            : `no ChatGPT sign-in at ${auth}`,
        )
      holdSignIn(resolve(auth))
      mkdirSync(join(home, "auth"), { recursive: true, mode: 0o700 })
      writeFileSync(openaiAuth, readFileSync(auth), { mode: 0o600 })
      writeFileSync(openaiAuthSource, resolve(auth))
      record(`real ChatGPT sign-in copied from ${resolve(auth)}`)
    }
    if (openai) await fakeOpenAi(openai, refreshes, signedOut)
    console.log(`home     ${home}\nevidence ${evidence}\nscript   ${existsSync(scriptPath) ? scriptPath : "echo"}`)
    describeFakes()
  },

  doctor: async () => {
    requireUp()
    const problems: Array<string> = []
    if (resolve(home) === resolve(join(homedir(), ".sigma"))) problems.push("home is the production ~/.sigma")
    const commit = sh(["git", "-C", REPO, "rev-parse", "--short", "HEAD"]).stdout.trim()
    const dirty = sh(["git", "-C", REPO, "status", "--porcelain"]).stdout.trim() !== ""
    console.log(`checkout ${REPO} ${commit}${dirty ? " (uncommitted changes)" : ""}`)
    console.log(`home     ${home}`)
    console.log(`script   ${existsSync(scriptPath) ? scriptPath : "none: sigma echoes"}`)
    describeFakes()
    if (
      existsSync(openaiPort) &&
      !tmux("capture-pane", "-p", "-t", "sigma:fake-openai").stdout.includes("fake ChatGPT on")
    )
      problems.push("the fake ChatGPT is not running")
    const owner = lockOwner()
    if (!owner) console.log("server   none running (exec or the TUI starts one)")
    else {
      console.log(`server   pid ${owner.pid}: ${owner.command}`)
      if (!owner.command.includes(MAIN)) problems.push(`the server does not run this checkout's ${MAIN}`)
      const reply = await call("initialize", { client: "verify-sigma", version: "0", protocol: 0 }).catch(
        (error: Error): Reply => ({ error: error.message }),
      )
      if (reply.error) problems.push(`initialize failed: ${JSON.stringify(reply.error)}`)
      else console.log(`protocol ${JSON.stringify(reply.result)}`)
    }
    for (const tool of ["tmux", "lsof"]) if (sh(["which", tool]).code !== 0) problems.push(`${tool} is not installed`)
    if (tuiOpen()) {
      const pane = paneState()
      const pid = tmux("display-message", "-p", "-t", TUI, "#{pane_pid}").stdout.trim()
      console.log(`tui      ${pane.dead ? `exited with ${pane.status}` : `running, pid ${pid}`}`)
    }
    if (problems.length > 0) fail(`not fit to drive:\n- ${problems.join("\n- ")}`)
    console.log("ok")
  },

  sigma: async () => {
    requireUp()
    const line = `sigma ${args.join(" ")}`
    record(line)
    const child = Bun.spawn([MAIN, ...args], { env: env(), stdout: "pipe", stderr: "pipe", cwd: REPO })
    process.stdout.write(`$ ${line}\n--- stdout\n`)
    let stdout = ""
    const decoder = new TextDecoder()
    const streamed = (async () => {
      for await (const chunk of child.stdout) {
        const text = decoder.decode(chunk, { stream: true })
        stdout += text
        process.stdout.write(text)
      }
    })()
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text(), streamed])
    const tail = `--- stderr\n${stderr}--- exit ${code}\n`
    process.stdout.write(tail)
    saveNumbered("sigma.txt", `$ ${line}\n--- stdout\n${stdout}${tail}`)
  },

  idle: async () => {
    requireUp()
    const seconds = Number(flag("--seconds") ?? 10)
    const watched = [
      { name: "tui", pid: tuiPid() },
      { name: "server", pid: lockOwner()?.pid },
    ].filter((each): each is { name: string; pid: number } => each.pid !== undefined)
    if (watched.length === 0) fail("neither a TUI nor a server is running in this run")
    const before = watched.map((each) => cpuSeconds(each.pid))
    await Bun.sleep(seconds * 1000)
    const report = watched
      .map(
        (each, i) =>
          `${each.name} pid ${each.pid}: ${(cpuSeconds(each.pid) - before[i]!).toFixed(2)}s CPU in ${seconds}s`,
      )
      .join("\n")
    save("idle.txt", report + "\n")
    console.log(report)
  },

  serve: async () => {
    requireUp()
    // --restart replaces the server that holds the lock once its runs settle, so wait for a new holder.
    const replaced = args.includes("--restart") ? lockOwner()?.pid : undefined
    if (lockOwner() && replaced === undefined) fail(`a server already holds ${lock}`)
    openWindow("serve", [MAIN, "serve", ...args])
    record(["serve", ...args].join(" "))
    const holder = () => lockOwner()?.pid
    if (!(await until(() => existsSync(socket) && holder() !== undefined && holder() !== replaced, 20_000)))
      fail(`the server did not take ${lock} in 20s:\n${tmux("capture-pane", "-p", "-t", "serve").stdout}`)
    console.log(`serving, pid ${lockOwner()!.pid}`)
  },

  "fake-mcp": async () => {
    requireUp()
    const [name, ...headers] = args
    if (!name) fail(usage)
    const log = join(evidence, `fake-mcp-${name}.ndjson`)
    rmSync(log, { force: true })
    openWindow(`mcp-${name}`, [join(import.meta.dir, "fake-mcp.ts"), socket, log, name!, ...headers])
    const registered = () => tmux("capture-pane", "-p", "-t", `sigma:mcp-${name}`).stdout.includes("registered at")
    if (!(await until(registered, 10_000)))
      fail(`the fake MCP server did not register:\n${tmux("capture-pane", "-p", "-t", `sigma:mcp-${name}`).stdout}`)
    record(`fake-mcp ${name} ${headers.map((header) => header.slice(0, header.indexOf("=") + 1) + "…").join(" ")}`)
    console.log(`fake MCP server ${name} registered; its requests go to ${log}`)
  },

  "fake-mcp-stop": async () => {
    requireUp()
    const [name] = args
    if (!name) fail(usage)
    tmux("kill-window", "-t", `sigma:mcp-${name}`)
    record(`fake-mcp-stop ${name}`)
    console.log(`fake MCP server ${name} stopped; its registration ends with its connection`)
  },

  client: async () => {
    requireUp()
    if (!existsSync(socket)) fail(`no server listens on ${socket}: drive.ts ${run} serve`)
    tmux("kill-window", "-t", "sigma:client")
    openWindow("client", [join(import.meta.dir, "hold-client.ts"), socket])
    const pane = () => tmux("capture-pane", "-p", "-t", "sigma:client").stdout
    const dead = () => tmux("display-message", "-p", "-t", "sigma:client", "#{pane_dead}").stdout.trim() === "1"
    await until(() => pane().includes("watching") || dead(), 10_000)
    if (!pane().includes("watching") || dead()) fail(`the client did not connect:\n${pane()}`)
    record("client")
    console.log("a client stays connected; drive.ts " + run + " client-stop closes it")
  },

  "client-stop": async () => {
    requireUp()
    const windows = tmux("list-windows", "-t", "sigma", "-F", "#{window_name}").stdout.split("\n")
    if (!windows.includes("client")) fail(`no client window: drive.ts ${run} client opens one`)
    tmux("kill-window", "-t", "sigma:client")
    record("client-stop")
    console.log("the client is closed; the server exits 30 s after it goes idle")
  },

  "kill-server": async () => {
    requireUp()
    const owner = lockOwner() ?? fail("no server holds this run's home lock")
    if (!owner.command.includes(MAIN)) fail(`refusing to kill pid ${owner.pid}, which is not this checkout's sigma`)
    process.kill(owner.pid, "SIGKILL")
    record(`kill-server SIGKILL pid ${owner.pid}`)
    if (!(await until(() => lockOwner()?.pid !== owner.pid, 5000))) fail(`pid ${owner.pid} still holds the lock`)
    console.log(`killed ${owner.pid}`)
  },

  rpc: async () => {
    requireUp()
    const ms = Number(flag("--timeout") ?? 5000)
    const [method, params] = args
    if (!method) fail(usage)
    record(`rpc ${method} ${params ?? ""}`)
    const reply = await call(method!, params ? JSON.parse(params) : undefined, ms).catch((error: Error) =>
      fail(error.message),
    )
    console.log(JSON.stringify(reply, null, 2))
    if (reply.error) process.exit(1)
  },

  watch: async () => {
    requireUp()
    await watchView()
  },

  "watch-auth": () => follow("watch-auth", "auth/watch", ({ item, until }) => item.phase === until),

  "watch-status": () => {
    return follow("watch-status", "status/watch", ({ item, until, conversation }) => {
      const trees: Array<any> = item._tag === "trees" ? item.trees : [item]
      const mine = trees.filter((tree) => !conversation || tree.conversation === conversation)
      if (item._tag === "trees" && until === "idle" && conversation && mine.length === 0) return true
      return mine.some((tree) => tree.status === until)
    })
  },

  tui: async () => {
    requireUp()
    const [sub, ...rest] = args
    args.splice(0, 1)
    switch (sub) {
      case "start": {
        if (tuiOpen()) fail("a TUI is already open in this run: tui stop first")
        openWindow("tui", [MAIN, ...rest])
        record(`tui start ${rest.join(" ")}`)
        console.log("opened; wait for READY with: tui wait READY")
        return
      }
      case "type":
        tmux("send-keys", "-t", TUI, "-l", rest.join(" "))
        record(`tui type ${JSON.stringify(rest.join(" "))}`)
        return
      case "paste": {
        // As a terminal pastes, in bracketed paste mode: what it does with a file dropped on it.
        tmux("set-buffer", "-b", "sigma-paste", rest.join(" "))
        tmux("paste-buffer", "-p", "-d", "-b", "sigma-paste", "-t", TUI)
        record(`tui paste ${JSON.stringify(rest.join(" "))}`)
        return
      }
      case "key":
        tmux("send-keys", "-t", TUI, ...rest)
        record(`tui key ${rest.join(" ")}`)
        return
      case "wait": {
        const ms = msFlag("--timeout", 10_000)
        const gone = switchOn("--gone")
        const text = args.join(" ")
        const met = await until(() => screen().includes(text) !== gone, ms)
        record(`tui wait ${gone ? "gone " : ""}${JSON.stringify(text)} ${met ? "met" : "timed out"}`)
        if (!met) fail(`timed out after ${ms}ms waiting for ${gone ? "no " : ""}${JSON.stringify(text)}:\n${screen()}`)
        return
      }
      case "screen": {
        const current = screen()
        if (rest[0]) save(`${rest[0]}.screen.txt`, current)
        process.stdout.write(current)
        return
      }
      case "stop": {
        tmux("send-keys", "-t", TUI, "C-c")
        record("tui stop")
        if (!(await until(() => paneState().dead, 10_000))) fail(`the TUI did not exit on ^C:\n${screen()}`)
        const last = tmux("capture-pane", "-p", "-S", "-", "-t", TUI).stdout.trim()
        save("tui-exit.screen.txt", last)
        console.log(`${last}\n[exited ${paneState().status}]`)
        tmux("kill-window", "-t", TUI)
        return
      }
      default:
        fail(usage)
    }
  },

  say: async () => {
    const steer = switchOn("--steer")
    const [id, ...words] = args
    const text = words.join(" ")
    if (text === "") fail(usage)
    await asAda(id, async (talk) => {
      const submitted = await talk.say(text, { steer })
      record(`say ${id} ${text}${steer ? " --steer" : ""}`)
      console.log(JSON.stringify(submitted))
    })
  },

  allow: () => answer(true),
  deny: () => answer(false),

  interrupt: async () => {
    const [id] = args
    await asAda(id, async (talk) => {
      const interrupted = await talk.interrupt()
      record(`interrupt ${id}`)
      console.log(JSON.stringify(interrupted))
    })
  },

  timeline: async () => {
    const status = flag("--until")
    const shows = flag("--shows")
    const unfolded = switchOn("--unfolded")
    const json = switchOn("--json")
    const name = flag("--save")
    const ms = msFlag("--timeout", 10_000)
    const [id] = args
    if (status !== undefined && !["idle", "waiting", "working"].includes(status)) fail(usage)
    await asAda(id, async (talk) => {
      const waited = [
        ...(status === undefined ? [] : [`status ${status}`]),
        ...(shows === undefined ? [] : [JSON.stringify(shows)]),
      ]
      const timeline = await talk.until(
        (now) =>
          (status === undefined || now.state.status === status) &&
          (shows === undefined || timelineText(now).includes(shows)),
        waited.length === 0 ? "the timeline" : waited.join(" and "),
        ms,
      )
      // Unfolded rows are a page of timeline/rows, whose before says where its earlier rows start.
      const page = unfolded ? await talk.call("timeline/rows", { unfolded: true }) : undefined
      const shown = page === undefined ? timeline : { ...timeline, rows: page.rows, before: page.before }
      const printed = json ? JSON.stringify(shown, null, 2) + "\n" : timelineText(shown) + "\n"
      record(
        `timeline ${id}${status === undefined ? "" : ` --until ${status}`}${shows === undefined ? "" : ` --shows ${shows}`}${unfolded ? " --unfolded" : ""}`,
      )
      process.stdout.write(printed)
      if (name !== undefined) save(name, printed)
    })
  },

  "keep-openai": async () => {
    requireUp()
    if (!existsSync(openaiAuth)) fail(`run ${run} has no ChatGPT sign-in at ${openaiAuth}: sign in first`)
    const source = existsSync(openaiAuthSource) ? readFileSync(openaiAuthSource, "utf8") : undefined
    if (source !== undefined && source !== KEPT_OPENAI)
      fail(
        `run ${run} holds the sign-in ${source}, which its down writes back; copy that file to ${KEPT_OPENAI} after the down instead`,
      )
    mkdirSync(join(KEPT_OPENAI, ".."), { recursive: true, mode: 0o700 })
    holdSignIn(KEPT_OPENAI)
    writeFileSync(KEPT_OPENAI, readFileSync(openaiAuth), { mode: 0o600 })
    writeFileSync(openaiAuthSource, KEPT_OPENAI)
    record(`kept the ChatGPT sign-in as ${KEPT_OPENAI}`)
    console.log(`kept ${KEPT_OPENAI}; this run holds it until its down, and later runs take it with up --openai-kept`)
  },

  down: async () => {
    if (!existsSync(dir)) return console.log(`run ${run} has nothing to stop`)
    const tui = tuiPid()
    if (tui !== undefined) {
      tmux("send-keys", "-t", TUI, "C-c")
      if (!(await until(() => paneState().dead, 5000))) process.kill(tui, "SIGKILL")
    }
    tmux("kill-server")
    if (existsSync(socket)) await call("server/stop", undefined, 15_000).catch(() => undefined)
    const owner = lockOwner()
    if (owner?.command.includes(MAIN)) process.kill(owner.pid, "SIGKILL")
    record("down")
    if (existsSync(openaiAuthSource) && existsSync(openaiAuth)) {
      const source = readFileSync(openaiAuthSource, "utf8")
      const current = readFileSync(openaiAuth)
      if (!current.equals(readFileSync(source))) {
        writeFileSync(source, current, { mode: 0o600 })
        record(`wrote the refreshed ChatGPT sign-in back to ${source}`)
      }
    }
    if (existsSync(openaiAuthSource)) releaseSignIn(readFileSync(openaiAuthSource, "utf8"))
    rmSync(openaiAuthSource, { force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(scriptPath, { force: true })
    rmSync(openaiPort, { force: true })
    rmSync(claudeFixture, { force: true })
    rmSync(realClaude, { force: true })
    rmSync(agyFixture, { force: true })
    rmSync(realAgy, { force: true })
    console.log(`stopped; evidence kept in ${evidence}`)
  },
}

const handler = commands[command!] ?? fail(usage)
await handler()
