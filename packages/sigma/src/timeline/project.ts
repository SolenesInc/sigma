// A conversation's timeline: the rows a client draws, made from a view's entries and documents. The projection is a
// function of the view alone, so every client at one commit holds the same rows, and a slow one can skip commits. It
// joins each call to its result, its approval and its job, names what the call acts on, and folds the calls a run that
// is over made in a row into one row.
import {
  CONFIGURED_KIND,
  COMPACTION_KIND,
  CONTINUED_KIND,
  FORKED_KIND,
  INTERRUPTED_KIND,
  MCP_UNLISTED_KIND,
  MODEL_CHANGED_KIND,
  RESET_KIND,
  RUN_END_KIND,
  STARTED_KIND,
  TARGET_CHANGED_KIND,
  INPUT_KIND,
  WITHDRAWN_KIND,
  type Author,
  type ModelSelection,
  type RunEnd,
  type Timeline,
  type TimelineRow,
  type TimelineState,
  type ToolKind,
  type WithdrawnPrompt,
} from "@sigma/protocol"
import { mailPayload, workerJobs } from "../agents.ts"
import { selectionOf } from "../providers.ts"
import { diffOf, filesOf, outputOf, presentCall, waitOf } from "./present.ts"

const MAIL_KIND = "mail"
const JOB_REPORT_KIND = "job_report"
const SUBAGENT_KIND = "subagent"
const APPROVAL_KIND = "approval"

/** An entry as a view or a page of the transcript holds it. */
export type SourceEntry = {
  readonly id: number
  readonly kind: string
  readonly model?: ReadonlyArray<unknown>
  readonly data?: unknown
}

export type Source = {
  readonly conversation: string
  readonly entries: ReadonlyArray<SourceEntry>
  readonly before?: number
  /** Entries after these that answer calls among them: they join those calls' rows and make no row themselves. */
  readonly later?: ReadonlyArray<SourceEntry>
  /** The view's documents by kind; none for a page of the transcript, which says nothing of what runs now. */
  readonly docs: Readonly<Record<string, unknown>>
}

type Block = {
  readonly type?: string
  readonly text?: string
  readonly thinking?: string
  readonly id?: string
  readonly name?: string
  readonly arguments?: unknown
}
type Message = {
  readonly role?: string
  readonly content?: string | ReadonlyArray<Block>
  readonly toolCallId?: string
  readonly isError?: boolean
  readonly timestamp?: number
  readonly usage?: { readonly totalTokens?: number }
  readonly details?: { readonly conversation?: number }
}
type JobState = "working" | "done" | "failed" | "stopped" | "cut off"
type Job = {
  readonly task: string
  readonly by: string
  readonly kind: "agent" | "command"
  readonly title: string
  readonly call: string
  readonly conversation?: number
  readonly state: JobState
}
type Request = {
  readonly callId: string
  readonly tool: string
  readonly arguments?: unknown
  readonly at: number
  readonly answer?: unknown
}
type LiveTool = { readonly callId: string; readonly status: string; readonly output?: string }
type Docs = {
  readonly live?: {
    readonly run?: unknown
    readonly generation?: {
      readonly message?: Message
      readonly retry?: { readonly at: number; readonly error: string }
    }
    readonly thought?: string
    readonly tools?: ReadonlyArray<LiveTool>
    readonly compactions?: ReadonlyArray<unknown>
    readonly compactionFailure?: { readonly error: string }
  }
  readonly inbox?: {
    readonly items?: ReadonlyArray<{
      readonly id: number
      readonly mode: string
      readonly content?: Message["content"]
      readonly entry?: SourceEntry
    }>
  }
  readonly agent?: {
    readonly model?: { readonly provider: string; readonly modelId: string }
    readonly thinkingLevel?: string
    readonly cwd?: string
  }
  readonly usage?: { readonly models?: Readonly<Record<string, { readonly totalTokens?: number }>> }
  readonly approvals?: { readonly auto?: boolean; readonly requests?: Readonly<Record<string, Request>> }
  readonly reaching?: { readonly wait?: { readonly target: string; readonly since: number } }
  readonly jobs?: { readonly jobs?: Readonly<Record<string, Job>> }
  readonly agents?: Parameters<typeof workerJobs>[0]
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type Row<Tag extends TimelineRow["_tag"]> = Mutable<Extract<TimelineRow, { _tag: Tag }>>

/** A row with what folding reads of it and no client is told. */
type Placed = {
  row: Mutable<TimelineRow>
  entry: number
  /** When its entry was written, and for a call when its result was. */
  at?: number
  endedAt?: number
  kind?: ToolKind
  files?: ReadonlyArray<string>
}
/** What ends a stretch of work: a row that is not work, or a run's end. */
type Item = Placed | { runEnd: RunEnd; entry: number }

const messageOf = (entry: SourceEntry) => entry.model?.[0] as Message | undefined
const dataOf = <A>(entry: SourceEntry) => (entry.data ?? {}) as A
const blocksOf = (content: Message["content"]): ReadonlyArray<Block> =>
  typeof content === "string" ? [{ type: "text", text: content }] : (content ?? [])
const textOf = (content: Message["content"]) =>
  blocksOf(content)
    .flatMap((block) => (block.type === "text" && block.text ? [block.text] : []))
    .join("")
/** What a person typed: their input's first text; the skills it named follow as text of their own. */
const typedOf = (content: Message["content"]) => blocksOf(content).find((block) => block.type === "text")?.text ?? ""

const resultText = (message: Message, entry: SourceEntry) => {
  const diagnostics = dataOf<{ diagnostics?: ReadonlyArray<{ readonly message: string }> }>(entry).diagnostics ?? []
  const content =
    typeof message.content === "string" || diagnostics.length === 0 ? message.content : message.content?.slice(0, -1)
  const notes = diagnostics.map((diagnostic) => diagnostic.message).join("\n")
  const output = textOf(content)
  return output === "" || notes === "" ? output + notes : output.replace(/\n$/, "") + "\n" + notes
}

const modelLabel = (selection: ModelSelection) =>
  [selection.provider, selection.model, selection.effort].filter((part) => part !== undefined).join(" · ")

const NOTICES: Readonly<
  Record<string, { event: Row<"notice">["event"]; text: (data: Record<string, unknown>, who: string) => string }>
> = {
  [STARTED_KIND]: { event: "started", text: (_, who) => who + "started the conversation" },
  [FORKED_KIND]: { event: "forked", text: (_, who) => who + "forked the conversation here" },
  [INTERRUPTED_KIND]: { event: "interrupted", text: (_, who) => who + "interrupted" },
  [CONTINUED_KIND]: { event: "continued", text: (_, who) => who + "continued" },
  [WITHDRAWN_KIND]: { event: "withdrew", text: (_, who) => who + "withdrew a waiting input" },
  [MODEL_CHANGED_KIND]: {
    event: "model",
    text: (data, who) => who + "switched to " + modelLabel(data["selection"] as ModelSelection),
  },
  [RESET_KIND]: {
    event: "reset",
    text: (_, who) => (who === "" ? "a new context started" : who + "started a new context"),
  },
  [COMPACTION_KIND]: {
    event: "compacted",
    text: (data, who) => who + "compacted the context" + (data["reason"] === "manual" ? "" : " to make room"),
  },
  [CONFIGURED_KIND]: {
    event: "configured",
    text: (data, who) =>
      who +
      (data["maxTurns"] === null
        ? "removed the turn limit"
        : "set the turn limit to " + String(data["maxTurns"]) + (data["maxTurns"] === 1 ? " turn" : " turns")),
  },
  [TARGET_CHANGED_KIND]: {
    event: "target_changed",
    text: (data) => {
      const instance = (data["to"] as { instance?: string } | undefined)?.instance ?? "another instance"
      return data["filesKept"] === true
        ? String(data["target"]) + " restarted as " + instance + ": files kept, processes gone"
        : String(data["target"]) +
            " was replaced by " +
            instance +
            ": files, processes and changes from before are gone"
    },
  },
  [MCP_UNLISTED_KIND]: {
    event: "mcp_unlisted",
    text: (data) =>
      "the MCP server " + String(data["server"]) + " offers this conversation no tools: " + String(data["reason"]),
  },
}

const isFolded = (item: Item): item is Placed =>
  "row" in item && (item.row._tag === "call" || item.row._tag === "reasoning")

/**
 * Folds the calls of the runs that are over: two or more calls made in a row, with what the model thought among them,
 * become one work row. What the model said stays a row, and so does a call alone. `made` holds what each work row stands
 * for.
 */
const fold = (items: ReadonlyArray<Item>, over: boolean) => {
  let settled = over ? items.length : -1
  for (let index = items.length - 1; index >= 0 && !over; index--)
    if ("runEnd" in items[index]!) {
      settled = index
      break
    }
  const rows: Mutable<TimelineRow>[] = []
  const stoodFor = new Map<string, Mutable<TimelineRow>[]>()
  let index = 0
  while (index < items.length) {
    let end = index
    while (end < settled && isFolded(items[end]!)) end++
    const made = items.slice(index, end) as Placed[]
    const calls = made.filter((placed) => placed.row._tag === "call")
    if (calls.length < 2) {
      const kept = end === index ? [items[index]!] : made
      rows.push(...kept.flatMap((item) => ("row" in item ? [item.row] : [])))
      index = Math.max(end, index + 1)
      continue
    }
    const kinds: Record<string, number> = {}
    const files = new Set<string>()
    for (const call of calls) {
      if (call.kind !== undefined) kinds[call.kind] = (kinds[call.kind] ?? 0) + 1
      for (const file of call.files ?? []) files.add(file)
    }
    const began = calls[0]!.at
    const times = calls.flatMap((call) => [call.at, call.endedAt]).filter((at) => at !== undefined)
    const ended = times.length === 0 ? undefined : Math.max(...times)
    let nth = 0
    while (nth < index && items[index - nth - 1]!.entry === made[0]!.entry) nth++
    const row: Row<"work"> = {
      _tag: "work",
      id: "w" + String(made[0]!.entry) + "." + String(nth),
      from: made[0]!.entry,
      to: made[made.length - 1]!.entry,
      calls: kinds,
      files: files.size,
      ...(began !== undefined && ended !== undefined && ended >= began ? { ms: ended - began } : {}),
    }
    rows.push(row)
    stoodFor.set(
      row.id,
      made.map((placed) => placed.row),
    )
    index = end
  }
  return { rows, made: stoodFor }
}

export type ProjectOptions = {
  /** In place of the rows, what the work row with this id stands for. */
  readonly work?: string
  /** Every run among the entries is over, though the newest one's end is not among them. */
  readonly over?: boolean
}

/** The calls among entries that none of them answers. */
export const openCalls = (entries: ReadonlyArray<SourceEntry>): Set<string> => {
  const open = new Set<string>()
  for (const entry of entries) {
    const message = messageOf(entry)
    if (entry.kind === "tool_result" && message?.toolCallId !== undefined) open.delete(message.toolCallId)
    else if (entry.kind === "assistant")
      for (const block of blocksOf(message?.content))
        if (block.type === "toolCall" && block.id !== undefined) open.add(block.id)
  }
  return open
}

/** The call an entry joins the row of: the one it answers, approves or names the agent of. */
export const joinedCall = (entry: SourceEntry): string | undefined =>
  entry.kind === "tool_result"
    ? messageOf(entry)?.toolCallId
    : entry.kind === APPROVAL_KIND
      ? dataOf<{ callId?: string }>(entry).callId
      : entry.kind === SUBAGENT_KIND
        ? dataOf<{ call?: string }>(entry).call
        : undefined

/** The rows of the entries of a source, and of what its documents say is being written and waited for now. */
export const projectRows = (source: Source, options: ProjectOptions = {}): TimelineRow[] => {
  const docs = source.docs as Docs
  const cwd = docs["agent"]?.cwd ?? ""
  const live = docs["live"]
  const results = new Map<string, SourceEntry>()
  const answers = new Map<string, { allow: boolean; author: Author }>()
  /** The agent each call started. `hosted`: its harness runs it, so the call's result is its end; a worker's is its start. */
  const agents = new Map<string, { conversation: string; title?: string; agentType?: string; hosted?: true }>()
  for (const entry of [...source.entries, ...(source.later ?? [])]) {
    if (entry.kind === "tool_result") {
      const message = messageOf(entry)
      if (message?.toolCallId === undefined) continue
      results.set(message.toolCallId, entry)
      if (message.details?.conversation !== undefined && !agents.has(message.toolCallId))
        agents.set(message.toolCallId, { conversation: String(message.details.conversation) })
    } else if (entry.kind === APPROVAL_KIND) {
      const data = dataOf<{ callId: string; allow: boolean; author: Author }>(entry)
      answers.set(data.callId, { allow: data.allow, author: data.author })
    } else if (entry.kind === SUBAGENT_KIND) {
      const data = dataOf<{ call: string; conversation: number; title: string; agentType?: string }>(entry)
      agents.set(data.call, {
        conversation: String(data.conversation),
        title: data.title,
        ...(data.agentType === undefined ? {} : { agentType: data.agentType }),
        hosted: true,
      })
    }
  }
  const jobs = new Map(Object.values(docs.jobs?.jobs ?? {}).map((job) => [job.call, job]))
  /** The approval each call waits on, the oldest first. A call a script made is `<the script's call>/<key>` and has no row: its script's call waits. */
  const unanswered = new Map<string, string>()
  for (const [approval, request] of Object.entries(docs["approvals"]?.requests ?? {})
    .filter(([, request]) => request.answer === undefined)
    .sort(([, left], [, right]) => left.at - right.at)) {
    const call = request.callId.split("/", 1)[0]!
    if (!unanswered.has(call)) unanswered.set(call, approval)
  }
  const running = new Map((live?.tools ?? []).map((tool) => [tool.callId, tool]))
  const working = live?.run !== undefined

  const callRow = (entry: SourceEntry, said: Message, block: Block): Placed => {
    const id = block.id!
    const name = block.name ?? ""
    const presented = presentCall(name, block.arguments, cwd)
    const resultEntry = results.get(id)
    const result = resultEntry === undefined ? undefined : messageOf(resultEntry)
    const answer = answers.get(id)
    const approval = unanswered.get(id)
    const tool = running.get(id)
    const job = jobs.get(id)
    const agent = agents.get(id)
    const status =
      result !== undefined
        ? answer?.allow === false
          ? "denied"
          : result.isError === true
            ? "failed"
            : "done"
        : approval !== undefined
          ? "waiting"
          : working || job?.state === "working"
            ? "running"
            : "interrupted"
    const diff = diffOf(name, block.arguments)
    const failed = result?.isError === true
    const resulted = result === undefined || resultEntry === undefined ? undefined : resultText(result, resultEntry)
    const wait = resulted === undefined || failed ? undefined : waitOf(name, resulted)
    const output =
      resulted !== undefined
        ? wait !== undefined
          ? wait.message === undefined
            ? undefined
            : outputOf("other", wait.message, false)
          : agent !== undefined && !failed
            ? undefined
            : outputOf(presented.kind, resulted, failed)
        : tool?.output !== undefined
          ? outputOf(presented.kind === "edit" ? "other" : presented.kind, tool.output, false)
          : undefined
    const agentState =
      job?.state ??
      (agent?.hosted !== true
        ? undefined
        : result === undefined
          ? working
            ? ("working" as const)
            : ("stopped" as const)
          : failed
            ? ("failed" as const)
            : ("done" as const))
    const row: Row<"call"> = {
      _tag: "call",
      id,
      entry: entry.id,
      kind: agent !== undefined ? "agent" : presented.kind,
      name,
      ...(presented.subject === undefined ? {} : { subject: presented.subject }),
      ...(presented.summary === undefined ? {} : { summary: presented.summary }),
      status,
      ...(approval === undefined ? {} : { approval }),
      ...(answer === undefined ? {} : { answer }),
      ...(diff === undefined ? {} : { diff }),
      ...(output === undefined ? {} : { output }),
      ...(wait === undefined ? {} : { received: wait.received }),
      ...(resultEntry === undefined ? {} : { result: resultEntry.id }),
      ...(agent === undefined
        ? {}
        : {
            agent: {
              conversation: agent.conversation,
              title: agent.title ?? job?.title ?? presented.subject ?? name,
              ...(agent.agentType === undefined ? {} : { agentType: agent.agentType }),
              ...(agentState === undefined ? {} : { state: agentState }),
            },
          }),
      ...(job === undefined || job.kind !== "command" ? {} : { background: job.state }),
      ...(result?.timestamp !== undefined && said.timestamp !== undefined && result.timestamp >= said.timestamp
        ? { ms: result.timestamp - said.timestamp }
        : {}),
    }
    return {
      row,
      entry: entry.id,
      kind: row.kind,
      files: filesOf(name, block.arguments, cwd),
      ...(said.timestamp === undefined ? {} : { at: said.timestamp }),
      ...(result?.timestamp === undefined ? {} : { endedAt: result.timestamp }),
    }
  }

  const saidRows = (entry: SourceEntry | undefined, message: Message, id: (index: number) => string): Placed[] =>
    blocksOf(message.content).flatMap((block, index): Placed[] => {
      const at = message.timestamp === undefined ? {} : { at: message.timestamp }
      const streaming = entry === undefined ? { streaming: true as const } : {}
      if (block.type === "text" && block.text) {
        const row: Row<"assistant"> = {
          _tag: "assistant",
          id: id(index),
          ...(entry === undefined ? {} : { entry: entry.id }),
          text: block.text,
          ...streaming,
          ...(entry === undefined ? {} : at),
        }
        return [{ row, entry: entry?.id ?? Number.MAX_SAFE_INTEGER, ...at }]
      }
      if (block.type === "thinking" && (block.thinking || entry === undefined)) {
        const row: Row<"reasoning"> = { _tag: "reasoning", id: id(index), text: block.thinking ?? "", ...streaming }
        return [{ row, entry: entry?.id ?? Number.MAX_SAFE_INTEGER, ...at }]
      }
      if (block.type === "toolCall" && block.id !== undefined && entry !== undefined)
        return [callRow(entry, message, block)]
      return []
    })

  const items: Item[] = []
  for (const entry of source.entries) {
    const message = messageOf(entry)
    const at = message?.timestamp === undefined ? {} : { at: message.timestamp }
    switch (entry.kind) {
      case INPUT_KIND:
      case "user": {
        const data = dataOf<{
          author?: Author
          skills?: ReadonlyArray<{ name: string }>
          images?: ReadonlyArray<string>
        }>(entry)
        const row: Row<"user"> = {
          _tag: "user",
          id: "e" + String(entry.id),
          entry: entry.id,
          ...(data.author === undefined ? {} : { author: data.author }),
          text: typedOf(message?.content),
          ...(data.images === undefined || data.images.length === 0 ? {} : { images: data.images }),
          ...(data.skills === undefined || data.skills.length === 0
            ? {}
            : { skills: data.skills.map((skill) => skill.name) }),
          ...at,
        }
        items.push({ row, entry: entry.id, ...at })
        break
      }
      case MAIL_KIND:
      case JOB_REPORT_KIND: {
        const data = dataOf<{ sender?: string; title?: string; status?: Exclude<JobState, "working"> }>(entry)
        const row: Row<"inbound"> = {
          _tag: "inbound",
          id: "e" + String(entry.id),
          entry: entry.id,
          source: entry.kind === MAIL_KIND ? "worker" : "job",
          name: (entry.kind === MAIL_KIND ? data.sender : data.title) ?? "background",
          ...(data.status === undefined ? {} : { status: data.status }),
          text: entry.kind === MAIL_KIND ? mailPayload(textOf(message?.content)) : textOf(message?.content),
        }
        items.push({ row, entry: entry.id, ...at })
        break
      }
      case "assistant":
        if (message !== undefined)
          items.push(...saidRows(entry, message, (index) => "e" + String(entry.id) + "." + String(index)))
        break
      case RUN_END_KIND: {
        const runEnd = dataOf<RunEnd>(entry)
        items.push({ runEnd, entry: entry.id })
        if (runEnd.outcome !== "answered") {
          const row: Row<"end"> = {
            _tag: "end",
            id: "e" + String(entry.id),
            entry: entry.id,
            outcome: runEnd.outcome,
            ...(runEnd.message === undefined ? {} : { message: runEnd.message }),
            ...(runEnd.reason === undefined ? {} : { reason: runEnd.reason }),
            ...(runEnd.provider === undefined ? {} : { provider: runEnd.provider }),
          }
          items.push({ row, entry: entry.id })
        }
        break
      }
      default: {
        const notice = NOTICES[entry.kind]
        if (notice === undefined) break
        const data = dataOf<Record<string, unknown> & { author?: Author }>(entry)
        // Withdrawn by an interrupt or a failed run, it names no one: the interrupt or the run's end says what happened.
        if (entry.kind === WITHDRAWN_KIND && data.author === undefined) break
        const handoff = entry.kind === RESET_KIND ? textOf(message?.content) : ""
        const stop =
          entry.kind === INTERRUPTED_KIND
            ? dataOf<{ requestId?: string; withdrawn?: ReadonlyArray<WithdrawnPrompt> }>(entry)
            : {}
        const row: Row<"notice"> = {
          _tag: "notice",
          id: "e" + String(entry.id),
          entry: entry.id,
          event: notice.event,
          ...(data.author === undefined ? {} : { author: data.author }),
          text: notice.text(data, data.author === undefined ? "" : data.author.name + " "),
          ...(handoff === "" ? {} : { detail: handoff }),
          ...(stop.requestId === undefined ? {} : { requestId: stop.requestId }),
          ...(stop.withdrawn === undefined ? {} : { withdrawn: stop.withdrawn }),
        }
        items.push({ row, entry: entry.id })
      }
    }
  }
  if (live?.thought !== undefined) {
    const row: Row<"reasoning"> = { _tag: "reasoning", id: "live.thought", text: live.thought, streaming: true }
    items.push({ row, entry: Number.MAX_SAFE_INTEGER })
  }
  const partial = live?.generation?.message
  if (partial !== undefined) items.push(...saidRows(undefined, partial, (index) => "live." + String(index)))
  const folded = fold(items, options.over === true)
  return options.work === undefined ? folded.rows : (folded.made.get(options.work) ?? [])
}

/** How full the context is: what the newest answer's request held, where its provider counts it. */
const contextOf = (entries: ReadonlyArray<SourceEntry>) => {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!
    if (entry.kind === RESET_KIND || entry.kind === COMPACTION_KIND) return undefined
    if (entry.kind !== "assistant") continue
    const total = messageOf(entry)?.usage?.totalTokens ?? 0
    return total > 0 ? total : undefined
  }
  return undefined
}

const INPUTS = new Set([INPUT_KIND, "user", JOB_REPORT_KIND, MAIL_KIND])

const stateOf = (source: Source): TimelineState => {
  const docs = source.docs as Docs
  const live = docs["live"]
  const cwd = docs["agent"]?.cwd ?? ""
  const approvals = Object.entries(docs["approvals"]?.requests ?? {})
    .filter(([, request]) => request.answer === undefined)
    .sort(([, left], [, right]) => left.at - right.at)
    .map(([approval, request]) => {
      const presented = presentCall(request.tool, request.arguments, cwd)
      return {
        approval,
        call: request.callId,
        kind: presented.kind,
        name: request.tool,
        ...(presented.subject === undefined ? {} : { subject: presented.subject }),
        at: request.at,
      }
    })
  const working = live?.run !== undefined
  let since: number | undefined
  if (working || approvals.length > 0)
    for (let index = source.entries.length - 1; index >= 0; index--) {
      const entry = source.entries[index]!
      if (entry.kind === RUN_END_KIND) break
      const at = messageOf(entry)?.timestamp
      if (INPUTS.has(entry.kind) && at !== undefined) since = at
    }
  const context = contextOf(source.entries)
  const reaching = docs["reaching"]?.wait
  const retry = live?.generation?.retry
  return {
    status: approvals.length > 0 ? "waiting" : working ? "working" : "idle",
    ...(since === undefined ? {} : { since }),
    model: selectionOf(docs["agent"] ?? {}),
    cwd,
    auto: docs["approvals"]?.auto === true,
    approvals,
    inbox: (docs["inbox"]?.items ?? []).flatMap((item) => {
      if (item.mode !== "steer" && item.mode !== "followUp") return []
      const author = item.entry === undefined ? undefined : dataOf<{ author?: Author }>(item.entry).author
      return [
        {
          submission: item.id,
          ...(author === undefined ? {} : { author }),
          text: typedOf(item.content),
          steer: item.mode === "steer",
        },
      ]
    }),
    jobs: [
      ...Object.values(docs.jobs?.jobs ?? {})
        .filter((job) => job.state === "working")
        .map((job) => ({
          id: job.task,
          by: job.by,
          kind: job.kind,
          title: job.title,
          call: job.call,
          ...(job.conversation === undefined ? {} : { conversation: String(job.conversation) }),
        })),
      ...workerJobs(docs.agents),
    ],
    tokens: Object.values(docs["usage"]?.models ?? {}).reduce((sum, usage) => sum + (usage.totalTokens ?? 0), 0),
    ...(context === undefined ? {} : { context }),
    ...(retry === undefined ? {} : { retry: { at: retry.at, error: retry.error } }),
    ...((live?.compactions?.length ?? 0) > 0 ? { compacting: true as const } : {}),
    ...(live?.compactionFailure === undefined
      ? {}
      : { compactionFailed: live.compactionFailure.error.replace(/^Summarization failed: /, "") }),
    ...(reaching === undefined ? {} : { reaching: { target: reaching.target, since: reaching.since } }),
  }
}

export const projectTimeline = (source: Source): Timeline => ({
  conversation: source.conversation,
  rows: projectRows(source),
  ...(source.before === undefined ? {} : { before: source.before }),
  state: stateOf(source),
})
