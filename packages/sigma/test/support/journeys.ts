// The journeys that have tapes: the steps a person takes, played against a server in process whose harness is real and
// whose model is the model server playing the journey's tape. `tapes.ts generate` plays one through the recorder to
// write its process fixture; a live test plays one straight.
import { existsSync, rmSync, watch, writeFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { ClaudeProcessSettings } from "@sigma/claude"
import type { EntryRecord } from "@sigma/protocol"
import type { Moved } from "@sigma/harness"
import { DEADLINE, deadline, RawClient } from "./raw.ts"
import {
  person,
  runEnds,
  runningServer,
  serving,
  settled,
  submit,
  tempHome,
  type ViewWatch,
  watchView,
} from "./server.ts"
import { sigmaEnv, stopServer } from "./terminal.ts"
import { claudePlayEnv } from "./harness-env.ts"
import type { ModelServer } from "./model-server.ts"

export const MODEL = "claude-haiku-5-5"

export interface Journey {
  readonly harnesses: ReadonlyArray<"claude">
  readonly ask?: "ask" | "auto"
  /** The journey kills its server, so the server runs as the `sigma` binary, in a process of its own. */
  readonly kills?: true
  readonly play: (session: Session) => Promise<void>
}

/** One conversation of a journey, as the person in the journey drives it. */
export interface Conversation {
  /** What the person's client holds of it; after a kill, the watch of the server that replaced the killed one. */
  readonly view: ViewWatch
  readonly submit: (text: string) => Promise<unknown>
  /** Until every run submitted so far has ended. */
  readonly settle: () => Promise<void>
  readonly until: (predicate: (watch: ViewWatch) => boolean) => Promise<void>
  readonly seen: () => ReadonlyArray<EntryRecord>
}

/** The conversation a journey starts on its harness, and the world around it: the model, its folder, its server. */
export interface Session extends Conversation {
  readonly cwd: string
  /** Forks the conversation after entry `at`: the fork goes on from what the conversation held there. */
  readonly fork: (at: number) => Promise<Conversation>
  /** The forks the journey made, in the order it made them. */
  readonly forks: ReadonlyArray<Conversation>
  /**
   * Kills the server with SIGKILL, as a crash would, and starts another on the same home, which every view watches.
   * With `forget`, the next server's Claude Code has a configuration folder of its own, so it holds none of the sessions
   * before, as when the machine's Claude folder was lost.
   */
  readonly kill: (options?: { readonly forget?: true }) => Promise<void>
  /** Lets go the model's replies held at `gate`. */
  readonly release: (gate: string) => void
  /** Until the model was asked for `lane`'s reply at `turn`. */
  readonly asked: (lane: string, turn: number) => Promise<void>
  /** The first subagent's conversation, once Claude Code started one. */
  readonly subagent: () => Promise<ViewWatch>
  /**
   * Writes a file in the conversation's folder. A fifo's reader may be a command the server in this process has yet to
   * let run, so the write waits off this thread.
   */
  readonly write: (path: string, text: string) => Promise<void>
  /** Until a file exists in the conversation's folder. */
  readonly appears: (path: string) => Promise<void>
  /** Answers the approval `approval` of the conversation as the person. */
  readonly answer: (approval: string, allow: boolean) => Promise<unknown>
  /** Stops the conversation's job `job` as the person. */
  readonly stopJob: (job: string) => Promise<unknown>
  /** Moves the calls that hold the conversation's run to the background as the person, and answers what the server did. */
  readonly background: () => Promise<Moved>
  /** Interrupts the conversation `conversation`, as a client names it, or with none the journey's own, as the person. */
  readonly interrupt: (conversation?: string) => Promise<unknown>
}

export const STOPPED_AT_END_PROMPT =
  "Use the Agent tool to start a general-purpose subagent, not in the background, and give it this task in its own words: begin a long command in the background and come back at once. Do not run any command yourself. Then reply with exactly what the subagent reported."

export const BACKGROUND_OUTLIVES_PROMPT =
  "Use the Agent tool with run_in_background set to true to start a general-purpose subagent, and give it this task in its own words: begin a long command in the background and come back at once. Do not run any command yourself, and do not wait for the subagent. Reply with exactly: started"

/** A file outside the conversation's folder, so reading it asks. */
const TOGETHER_READ = "/tmp/sigma-together.txt"
export const TOGETHER_PROMPT = `Make these two tool calls together in one response: the Bash tool with the command \`cat pipe\`, and the Read tool on ${TOGETHER_READ}. Then reply with exactly: both done`
/** The call of the tape's command, which runs beside the read. */
export const TOGETHER_COMMAND = "toolu_01TogetherBashCall0001"

type Requests = Record<string, { tool: string; answer?: unknown }>
const requests = (watch: ViewWatch) =>
  (watch.view().docs["approvals"] as { requests?: Requests } | undefined)?.requests ?? {}
/** The key of the unanswered approval of a call of `tool`, if one waits. */
export const waitingFor = (watch: ViewWatch, tool: string) =>
  Object.entries(requests(watch)).find(([, request]) => request.tool === tool && request.answer === undefined)?.[0]
type Slot = { callId: string; name: string; status: string }
/** Whether a call of `tool` runs, as the conversation's live document shows it. */
export const runs = (watch: ViewWatch, tool: string) =>
  ((watch.view().docs["live"] as { tools?: Slot[] } | undefined)?.tools ?? []).some(
    (slot) => slot.name === tool && slot.status === "running",
  )

export const JOB_STOP_PROMPT =
  "Use the Bash tool twice, both with run_in_background set to true, to run sleep 600 and sleep 601. Do not wait for them. Reply with exactly: started"

export const JOB_STOP_AGENT_PROMPT =
  "Use the Agent tool twice, both with run_in_background set to true, to start two general-purpose subagents, First helper and Second helper. Do not wait for them. Reply with exactly: started"

type JobRow = { task: string; title: string; state: string; conversation?: number }
/** The conversation's jobs, as its jobs document holds them. */
export const jobsOf = (watch: ViewWatch): ReadonlyArray<JobRow> =>
  Object.values((watch.view().docs["jobs"] as { jobs?: Record<string, JobRow> } | undefined)?.jobs ?? {})

export const BASH_MOVED_PROMPT =
  "Use the Bash tool to wait for the file go. If the command moves to the background, reply with exactly: moved on. When it ends, reply with exactly: it finished"
/** The call of the tape's command, which a person moves. */
export const BASH_MOVED_COMMAND = "toolu_01BashMovedCall0000001"

export const BASH_TIMEOUT_PROMPT =
  "Use the Bash tool with a timeout of 5000 ms to wait for the file go. If the command moves to the background, reply with exactly: moved on. When it ends, reply with exactly: it finished"

export const AGENT_MOVED_PROMPT =
  "Use the Agent tool to start a general-purpose subagent called Helper, not in the background. If it moves to the background, reply with exactly: moved on. When it ends, reply with exactly what it reported."
/** The call of the tape's subagent, which a person moves. */
export const AGENT_MOVED_CALL = "toolu_01AgentMovedCall000001"

export const MOVED_THEN_INTERRUPTED_PROMPT =
  "Use the Bash tool to wait for the file go, then for the file never. When a background command ends, reply with exactly: it finished"
/** The call of the tape's first command, which a person moves. */
export const MOVED_THEN_INTERRUPTED_COMMAND = "toolu_01MovedThenStopCall001"

export const MOVE_AT_APPROVAL_PROMPT =
  "Use the Bash tool to run: touch made.txt; sleep 4; echo finished. Then reply with exactly: done"
/** The call of the tape's command, which a person is asked about. */
export const MOVE_AT_APPROVAL_COMMAND = "toolu_01MoveAtApprovalCall01"

export const REMEMBER_PLUM = "Remember the word PLUM. Reply with exactly: noted"
export const REMEMBER_KIWI = "Also remember the word KIWI. Reply with exactly: noted"
export const RECALL = "Which words did I ask you to remember? Reply with them only, in order."

export const journeys: Readonly<Record<string, Journey>> = {
  // A conversation is forked twice, once mid-conversation, after the first word, and once at its end: each fork's
  // Claude Code session holds what its parent's held at the fork's entry, and nothing after it.
  fork_mid_and_end: {
    harnesses: ["claude"],
    play: async (s) => {
      await s.submit(REMEMBER_PLUM)
      await s.settle()
      const mid = s.seen().at(-1)!.id
      await s.submit(REMEMBER_KIWI)
      await s.settle()
      const end = s.seen().at(-1)!.id
      for (const at of [mid, end]) {
        const fork = await s.fork(at)
        await fork.submit(RECALL)
        await fork.settle()
      }
    },
  },
  // The server is killed while its conversation's Claude Code waits for the next run, and the next server's run
  // resumes the session.
  remembers_after_kill: {
    harnesses: ["claude"],
    kills: true,
    play: async (s) => {
      await s.submit(REMEMBER_PLUM)
      await s.settle()
      await s.kill()
      await s.submit(RECALL)
      await s.settle()
    },
  },
  // The server is killed, and the next server's Claude Code no longer holds the conversation's session: its run starts a
  // fresh session, told the conversation so far.
  retold_after_session_lost: {
    harnesses: ["claude"],
    kills: true,
    play: async (s) => {
      await s.submit(REMEMBER_PLUM)
      await s.settle()
      await s.kill({ forget: true })
      await s.submit(RECALL)
      await s.settle()
    },
  },
  // Claude Code runs a read-only command and a read together: the command waits on a pipe, which runs without asking,
  // while the read of a file outside the folder asks a person. The journey feeds the pipe, and once the command has
  // ended, allows the read.
  call_runs_while_another_asks: {
    harnesses: ["claude"],
    play: async (s) => {
      Bun.spawnSync(["mkfifo", join(s.cwd, "pipe")])
      writeFileSync(TOGETHER_READ, "together\n")
      await s.submit(TOGETHER_PROMPT)
      await s.until((watch) => waitingFor(watch, "Read") !== undefined && runs(watch, "Bash"))
      await s.write("pipe", "piped\n")
      await s.until((watch) => !runs(watch, "Bash"))
      await s.answer(waitingFor(s.view, "Read")!, true)
      await s.settle()
      rmSync(TOGETHER_READ)
    },
  },
  // A background subagent's command outlives the subagent. Once the journey lets the command end, Claude Code wakes the
  // subagent, and the subagent's second end wakes the parent.
  background_subagent_command_outlives: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(BACKGROUND_OUTLIVES_PROMPT)
      // The parent and the subagent ask at once: the subagent starts once the parent's turn has ended, when sigma has
      // counted what it spent, so the two never stream at once.
      await s.asked("sub", 1)
      await s.until(
        (watch) =>
          Object.keys((watch.view().docs["usage"] as { models?: object } | undefined)?.models ?? {}).length > 0,
      )
      s.release("subagent")
      await s.settle()
      await s.write("go", "")
      await s.appears("outlived.txt")
      await s.until(settled(2))
    },
  },
  // Claude Code starts two background commands. The person stops the first while the conversation is idle: its report
  // joins the transcript and no run starts, and the second keeps working. The person's next prompt starts a run, and
  // while it works the person stops the second.
  job_stop: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(JOB_STOP_PROMPT)
      await s.settle()
      await s.until((watch) => jobsOf(watch).filter((job) => job.state === "working").length === 2)
      await s.stopJob(jobsOf(s.view).find((job) => job.title === "First sleep")!.task)
      await s.until((watch) => watch.seen().some((entry) => entry.kind === "job_report"))
      await s.submit("Reply with exactly: done")
      await s.asked("main", 3)
      await s.stopJob(jobsOf(s.view).find((job) => job.title === "Second sleep")!.task)
      await s.until((watch) => jobsOf(watch).every((job) => job.state === "stopped"))
      s.release("working")
      await s.settle()
    },
  },
  // Claude Code starts two background subagents, which keep working. While the parent's run waits on them, the person
  // stops the first with job/stop and the second by interrupting the subagent's own conversation: each report names
  // the person, and the parent's run ends once both stopped.
  job_stop_agent: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(JOB_STOP_AGENT_PROMPT)
      await Promise.all([s.asked("parent", 2), s.asked("first", 1), s.asked("second", 1)])
      await s.until((watch) => jobsOf(watch).filter((job) => job.state === "working").length === 2)
      await s.stopJob(jobsOf(s.view).find((job) => job.title === "First helper")!.task)
      await s.until((watch) => jobsOf(watch).find((job) => job.title === "First helper")!.state === "stopped")
      await s.interrupt(String(jobsOf(s.view).find((job) => job.title === "Second helper")!.conversation))
      await s.until((watch) => jobsOf(watch).every((job) => job.state === "stopped"))
      await s.settle()
    },
  },
  // Claude Code runs a command in the foreground, which holds the run. The person moves it to the background at once,
  // before Claude Code has announced the command as a task: Claude Code moves it as it announces it, the call gets its
  // result, and the run answers. Once the journey lets the command end, Claude Code begins a turn for its end.
  bash_moved: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(BASH_MOVED_PROMPT)
      await s.until((watch) => runs(watch, "Bash"))
      await s.background()
      await s.until((watch) => jobsOf(watch).some((job) => job.state === "working"))
      await s.settle()
      await s.write("go", "")
      await s.until(settled(2))
    },
  },
  // The person moves the command that holds the run, and Claude Code goes on to a second command, which holds the run
  // in its turn. The person interrupts: the run and the second command stop, and the moved one works on. Once the
  // journey lets it end, Claude Code begins a turn for its end.
  bash_moved_then_interrupted: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(MOVED_THEN_INTERRUPTED_PROMPT)
      await s.until((watch) => runs(watch, "Bash"))
      await s.background()
      // The moved command has its result, so the command that runs is the second.
      await s.until((watch) => watch.seen().some((entry) => entry.kind === "tool_result") && runs(watch, "Bash"))
      await s.interrupt()
      await s.settle()
      await s.write("go", "")
      await s.until(settled(2))
    },
  },
  // Claude Code asks the person about a command, and the person asks for a move while it waits: nothing moves and
  // nothing is kept. Once allowed, the command runs in the foreground to its result, though it runs for 4 s, past the
  // 3 s after which Claude Code announces it as a task that a kept move would take.
  bash_move_asked_at_approval: {
    harnesses: ["claude"],
    play: async (s) => {
      await s.submit(MOVE_AT_APPROVAL_PROMPT)
      await s.until((watch) => waitingFor(watch, "Bash") !== undefined)
      await s.background()
      await s.answer(waitingFor(s.view, "Bash")!, true)
      await s.settle()
    },
  },
  // Claude Code runs a command with a timeout shorter than the command, and at the timeout moves it to the background
  // by itself. The timeout comes after Claude Code has announced the command as a task in the foreground, about 3 s in:
  // a command whose timeout comes before that is announced in the background from the start. Once the journey lets the command end, Claude Code begins a turn for its end.
  bash_moved_at_timeout: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(BASH_TIMEOUT_PROMPT)
      await s.settle()
      await s.write("go", "")
      await s.until(settled(2))
    },
  },
  // Claude Code starts a subagent in the foreground, which holds the run. Once the subagent has its conversation, the
  // person moves it to the background: its call gets its result and the parent answers, while its run waits on the
  // subagent. The journey then lets the subagent answer, and Claude Code begins a turn for its end.
  agent_moved: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(AGENT_MOVED_PROMPT)
      await s.subagent()
      await s.background()
      // The subagent answers once the parent's turn has ended, when sigma has counted what it spent, so the two never
      // stream at once.
      await s.until(
        (watch) =>
          Object.keys((watch.view().docs["usage"] as { models?: object } | undefined)?.models ?? {}).length > 0,
      )
      s.release("helper")
      await s.settle()
    },
  },
  // A foreground subagent starts a background command and ends while the command still works: Claude Code stops the
  // command as the subagent ends.
  subagent_command_stopped_at_end: {
    harnesses: ["claude"],
    ask: "auto",
    play: async (s) => {
      await s.submit(STOPPED_AT_END_PROMPT)
      await s.settle()
    },
  },
}

/**
 * The server a journey plays on: in this process, or, for a journey that kills it, the `sigma` binary, whose Claude
 * Code is `claude`'s executable, or the bundled one, in `claude`'s environment. A server that replaces a killed one and
 * forgets gets a new Claude Code configuration folder, made as `claudePlayEnv` makes one, and removed with the server.
 */
const journeyServer = async (
  journey: Journey,
  home: ReturnType<typeof tempHome>,
  claude: ClaudeProcessSettings,
  model: ModelServer,
) => {
  if (!journey.kills) {
    const server = await runningServer([], { home, claude })
    return { kill: undefined, stop: () => server[Symbol.asyncDispose]() }
  }
  const envWith = (extra: Record<string, string>) =>
    sigmaEnv(home, { ...claude.env, SIGMA_CLAUDE: claude.executable ?? "", ...extra })
  let env = envWith({})
  const forgotten: Array<Disposable> = []
  let server = await serving(env)
  return {
    kill: async (options?: { readonly forget?: true }) => {
      server.kill("SIGKILL")
      await server.exited
      if (options?.forget) {
        const fresh = claudePlayEnv(model.url)
        forgotten.push(fresh)
        env = envWith({ CLAUDE_CONFIG_DIR: fresh.env.CLAUDE_CONFIG_DIR })
      }
      server = await serving(env)
    },
    stop: async () => {
      await stopServer(home)
      await server.exited
      for (const each of forgotten) each[Symbol.dispose]()
    },
  }
}

/** Opens a conversation of `journey` on a server whose Claude Code is `claude`, playing `model`'s tape. */
export const openSession = async (journey: Journey, claude: ClaudeProcessSettings, model: ModelServer) => {
  const home = tempHome()
  const server = await journeyServer(journey, home, claude, model)
  let client = await RawClient.connect(home.socket)
  /** Each conversation the journey watches, watched again by the next server after a kill. */
  const watched: Array<() => Promise<void>> = []
  const watching = async (conversation: string): Promise<Conversation> => {
    let view = watchView(client, conversation)
    await view.until(() => true)
    watched.push(async () => {
      view = watchView(client, conversation)
      await view.until(() => true)
    })
    let submitted = 0
    return {
      get view() {
        return view
      },
      submit: (text) => {
        submitted = runEnds(view.seen()).length + 1
        return submit(client, conversation, text, crypto.randomUUID(), person("ada"))
      },
      settle: () => view.until(settled(submitted)),
      until: (predicate) => view.until(predicate),
      seen: () => view.seen(),
    }
  }
  const conversation = (
    await client.call("conversation/start", {
      author: person("ada"),
      cwd: home.dir,
      provider: "claude",
      model: MODEL,
      approvals: journey.ask ?? "ask",
    })
  ).result.conversation as string
  const root = await watching(conversation)
  const forks: Array<Conversation> = []
  const session: Session & AsyncDisposable = {
    cwd: home.dir,
    get view() {
      return root.view
    },
    submit: root.submit,
    settle: root.settle,
    until: root.until,
    seen: root.seen,
    fork: async (at) => {
      const forked = (await client.call("conversation/fork", { author: person("ada"), conversation, at })).result
        .conversation as string
      forks.push(await watching(forked))
      return forks.at(-1)!
    },
    forks,
    kill: async (options) => {
      if (!server.kill) throw new Error("a journey that kills its server says so with kills: true")
      client.close()
      await server.kill(options)
      client = await RawClient.connect(home.socket)
      for (const watch of watched) await watch()
    },
    release: (gate) => model.release(gate),
    asked: (lane, turn) => deadline(model.asked(lane, turn), DEADLINE, `lane ${lane} to ask at turn ${turn}`),
    subagent: async () => {
      await root.until((watch) => watch.seen().some((entry) => entry.kind === "subagent"))
      const entry = root.seen().find((entry) => entry.kind === "subagent")!
      return watchView(client, String((entry.data as { conversation: number }).conversation))
    },
    write: (path, text) => deadline(writeFile(join(home.dir, path), text), DEADLINE, `writing ${path}`),
    appears: (path) => appears(join(home.dir, path)),
    answer: (approval, allow) =>
      client.call("approval/resolve", { conversation, approval, author: person("ada"), allow }),
    stopJob: (job) => client.call("job/stop", { conversation, job, author: person("ada") }),
    background: async () =>
      (await client.call("conversation/background", { conversation, author: person("ada") })).result as Moved,
    interrupt: (target = conversation) =>
      client.call("conversation/interrupt", { conversation: target, author: person("ada") }),
    [Symbol.asyncDispose]: async () => {
      client.close()
      await server.stop()
      rmSync(home.dir, { recursive: true, force: true })
    },
  }
  return session
}

/** Until `path` exists. */
const appears = (path: string) => {
  let watcher: ReturnType<typeof watch> | undefined
  return deadline(
    new Promise<void>((resolve) => {
      const check = () => existsSync(path) && resolve()
      watcher = watch(join(path, ".."), check)
      check()
    }),
    DEADLINE,
    `${path} to appear`,
  ).finally(() => watcher?.close())
}
