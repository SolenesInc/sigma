// The test client: a client as a person at one would use it. It starts or opens conversations as its author, sends
// input, answers approvals, and holds each conversation's timeline, the rows and state a client draws. It speaks raw
// JSON-RPC over the server's socket, so it works on a server in process, on the `sigma` binary and on a live server.
import type { Author, Timeline, TimelineRow, TimelineState, Window } from "@sigma/protocol"
import type { Home } from "../../src/home.ts"
import { RawClient, type Reply } from "./raw.ts"
import { person, watchTimeline } from "./server.ts"
import { timelineText } from "./timeline-text.ts"

export type Approval = TimelineState["approvals"][number]
type Row<Tag extends TimelineRow["_tag"]> = Extract<TimelineRow, { _tag: Tag }>

const resultOf = (method: string, reply: Reply) => {
  if (reply.error !== undefined) throw new Error(method + " was refused: " + reply.error.message)
  return reply.result
}

/** One conversation as the test client holds it. */
export interface Conversation {
  readonly id: string
  /** The timeline now: the first one the watch sent, with every change since. */
  readonly timeline: () => Timeline
  /** The timeline as text, for a person or an agent to read. */
  readonly text: () => string
  /** Waits until the timeline satisfies `predicate`; a wait that times out prints the timeline. */
  readonly until: (predicate: (timeline: Timeline) => boolean, what?: string, ms?: number) => Promise<Timeline>
  /** Calls `method` on this conversation as the client's author, and returns its result. A refusal throws. */
  readonly call: (method: string, params?: Record<string, unknown>) => Promise<any>
  /** Submits input; with `steer` it enters the working run at its next step. */
  readonly say: (text: string, options?: { readonly steer?: boolean; readonly requestId?: string }) => Promise<any>
  /** The oldest approval waiting for a person, once there is one. */
  readonly approval: () => Promise<Approval>
  readonly allow: (approval?: Approval) => Promise<void>
  readonly deny: (approval?: Approval) => Promise<void>
  readonly interrupt: () => Promise<any>
  /** The timeline's rows with each work row opened into the calls it stands for, as timeline/rows answers its id. */
  readonly unfolded: () => Promise<ReadonlyArray<TimelineRow>>
  /** The calls among the unfolded rows. */
  readonly calls: () => Promise<ReadonlyArray<Row<"call">>>
}

/** The run that answered with `text` is over. */
export const answered = (text: string) => (timeline: Timeline) =>
  timeline.state.status === "idle" &&
  timeline.rows.some((row) => row._tag === "assistant" && row.text === text && row.streaming !== true)

export type TestClient = Awaited<ReturnType<typeof testClient>>

export const testClient = async (home: Home, author: Author = person("ada")) => {
  const raw = await RawClient.connect(home.socket)

  const open = (id: string, window?: Window): Conversation => {
    const watch = watchTimeline(raw, id, window)
    const text = () => {
      try {
        return timelineText(watch.timeline())
      } catch {
        return "conversation " + id + ": no timeline yet"
      }
    }
    // A watch the server ends, such as one of a conversation that does not exist, ends the wait with the server's word.
    const ended = watch.ended.then((reply) => {
      throw new Error("timeline/watch ended: " + ((reply as Reply).error?.message ?? "the server closed it"))
    })
    ended.catch(() => {})
    const until: Conversation["until"] = (predicate, what = "the timeline condition", ms) =>
      Promise.race([watch.until(predicate, ms), ended]).then(
        () => watch.timeline(),
        (error: Error) => {
          throw new Error(error.message + ": " + what + "\n" + text())
        },
      )
    const call: Conversation["call"] = async (method, params = {}) =>
      resultOf(method, await raw.call(method, { conversation: id, author, ...params }))
    const approval = async () =>
      (await until((timeline) => timeline.state.approvals.length > 0, "an approval")).state.approvals[0]!
    const resolve = async (allow: boolean, given?: Approval) => {
      const answer = await call("approval/resolve", { approval: (given ?? (await approval())).approval, allow })
      if (answer.accepted !== true) throw new Error("the approval was answered already\n" + text())
    }
    const unfolded = async () => {
      const opened = await Promise.all(
        watch
          .timeline()
          .rows.map(
            async (row): Promise<ReadonlyArray<TimelineRow>> =>
              row._tag === "work"
                ? (await call("timeline/rows", { from: row.from, to: row.to, work: row.id })).rows
                : [row],
          ),
      )
      return opened.flat()
    }
    return {
      id,
      timeline: watch.timeline,
      text,
      until,
      call,
      say: (words, options = {}) =>
        call("conversation/submit", {
          text: words,
          requestId: options.requestId ?? crypto.randomUUID(),
          ...(options.steer === true ? { steer: true } : {}),
        }),
      approval,
      allow: (given) => resolve(true, given),
      deny: (given) => resolve(false, given),
      interrupt: () => call("conversation/interrupt"),
      unfolded,
      calls: async () => (await unfolded()).filter((row): row is Row<"call"> => row._tag === "call"),
    }
  }

  return {
    author,
    /** The connection, for a call no verb here makes. */
    raw,
    /** Starts a conversation as this client's author, in the home's folder unless `options` names another. */
    start: async (options: Record<string, unknown> = {}) =>
      open(
        resultOf("conversation/start", await raw.call("conversation/start", { cwd: home.dir, author, ...options }))
          .conversation as string,
      ),
    /** Opens a conversation that exists, such as a worker's or one another client started. */
    open,
    close: () => raw.close(),
    [Symbol.asyncDispose]: async () => raw.close(),
  }
}
