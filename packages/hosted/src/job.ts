// The tasks of a harness's jobs. `hosted.job` is the run of a subagent the harness started, in a conversation of its
// own. It takes the frames and callbacks its process routes to the subagent, and commits them through itself, not
// through the run that started it (D1): its messages, its calls and their results, the approvals it waits on, and the
// subagents it starts. A background `hosted.job-anchor` in the parent owns the subagent's conversation, so the parent's
// run can end while the job works (F6). A background command is the engine's `command` job task. A job ends when the
// harness says it did; a person's stop or a restart aborts it, and one whose process ends first is cut off (D6). A job
// of its parent's `jobs` ends there too, and a stopped or cut-off one tells its parent in a report.
import {
  endJob,
  endRun,
  endStopped,
  type JobEnd,
  type JobLinks,
  LiveDoc,
  type TaskApi,
  TaskServices,
} from "@sigma/harness"
import {
  type AnyTask,
  defineTask,
  type EntryId,
  idFromNumber,
  type NextTaskState,
  type TaskRuntime,
} from "@sigma/kernel"
import { Deferred, Effect, Semaphore } from "effect"
import type { Frame } from "./adapter.ts"
import { ENDED_WITH_PROCESS, type Hosted, type Job } from "./links.ts"
import { expireApprovals, makeTranscript, type Transcript } from "./transcript.ts"

export const JOB_KIND = "hosted.job"
export const JOB_ANCHOR_KIND = "hosted.job-anchor"

/**
 * The tasks of a harness's subagents, which live as long as their harness process: a server stop cuts them off, not
 * waits (D5). A command's job task is the engine's `command`.
 */
export const JOB_KINDS: ReadonlySet<string> = new Set([JOB_KIND, JOB_ANCHOR_KIND])

/**
 * `task`: the harness's id of the subagent's task. `harness`: the adapter's name, which a cut-off job's texts say.
 * `parent`: the conversation of the run that started the subagent, whose `jobs` holds the job while it is background
 * work: from its start, or once the harness moved it there. A subagent's own subagent has none.
 */
type JobInput = { call: string; title: string; task: string; harness: string; parent?: number }
type JobCheckpoint = { phase: "wait" }
type JobResult = { entryId?: EntryId }
type JobRuntime = TaskRuntime<JobInput, JobCheckpoint, JobResult>
type JobNext = NextTaskState<JobCheckpoint, JobResult>

/** Commits one frame of the subagent. */
const handle = (transcript: Transcript, frame: Frame) =>
  Effect.gen(function* () {
    switch (frame.type) {
      case "said":
        return yield* transcript.said(frame.content, frame.response, frame.at)
      case "results":
        return yield* Effect.asVoid(transcript.results(frame))
      case "job":
        // A subagent this one started is hosted under it; a command it started is its own work, not a job of a parent.
        return frame.kind === "agent" ? yield* transcript.host(frame) : undefined
      default:
        return undefined
    }
  })

/** Commits the job's frames, in the order its process read them, until it ends. */
const work = (job: Job, transcript: Transcript, serially: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const items = job.inbox[Symbol.asyncIterator]()
    for (;;) {
      const next = yield* Effect.promise(() => items.next())
      if (next.done) return ENDED_WITH_PROCESS
      if ("frame" in next.value) {
        yield* serially(handle(transcript, next.value.frame))
        continue
      }
      const end = next.value.end
      // The harness reports a subagent's final answer only with its end, so it becomes the answer in its conversation.
      if (end.status === "completed" && end.summary) {
        yield* serially(transcript.recordText(end.summary, `${job.task}/summary`, undefined))
      }
      return end
    }
  })

/**
 * Ends the job aborted, as a person's stop or a restart does: its questions are withdrawn and its run ends `aborted`.
 * A job its process still holds is stopped, and its parent told; one a restart left is cut off with the process that
 * ran it (D6).
 */
const endAborted = (
  links: JobLinks<Hosted>,
  input: JobInput,
  runtime: JobRuntime,
  api: TaskApi,
  live: boolean,
  ended?: JobEnd,
) =>
  Effect.gen(function* () {
    const parent = input.parent === undefined ? undefined : yield* api.conversation(idFromNumber(input.parent))
    return yield* runtime.commit((tx) =>
      Effect.gen(function* (): Generator<Effect.Effect<any, any, never>, JobNext, never> {
        links.forget(runtime.taskId)
        const doc = yield* tx.doc(LiveDoc, runtime.conversationId)
        yield* expireApprovals(tx, runtime.conversationId, runtime.taskId)
        const end: JobEnd = live ? { status: "stopped" } : ENDED_WITH_PROCESS
        if (parent !== undefined) {
          // A job the harness said ended before its stop ends as the harness said, which reported it already.
          if (live && ended === undefined) yield* endStopped(tx, parent, input.task, runtime.now())
          else yield* endJob(tx, parent.id, input.task, ended ?? end, runtime.now())
        }
        const detail = live ? undefined : cutOff(input.harness)
        yield* endRun(
          tx,
          doc,
          runtime.taskId,
          { status: "unanswered", reason: "aborted", ...(detail === undefined ? {} : { detail }) },
          api.runOwner,
        )
        return { status: "terminal", outcome: { status: "aborted" } }
      }),
    )
  })

/** What a cut-off job's run ends with. */
const cutOff = (harness: string) => `${harness} ended before the job did`

/** The newest entry of the subagent's conversation: what it answered. */
const latest = (runtime: JobRuntime) => Effect.map(runtime.entries({}, 1), (page) => page.items[0]?.id)

export const makeJobTask = (links: JobLinks<Hosted>) =>
  defineTask<JobInput, JobCheckpoint, JobResult, TaskServices>({
    name: JOB_KIND,
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: (task, runtime) =>
        Effect.gen(function* () {
          const api = yield* TaskServices
          const { job, from } = yield* Deferred.await(links.link(runtime.taskId))
          const serial = yield* Semaphore.make(1)
          const serially = <A, E>(effect: Effect.Effect<A, E>) => serial.withPermits(1)(effect)
          const transcript = makeTranscript({
            ...from,
            runtime,
            api,
            commit: (body) => runtime.commit(body as never),
            serially,
          })
          yield* Deferred.succeed(job.callbacks, transcript.callbacks)
          const ended = yield* Effect.ensuring(work(job, transcript, serially), transcript.settleOwn)
          const answer = yield* latest(runtime)
          yield* runtime.commit((tx) =>
            Effect.gen(function* (): Generator<Effect.Effect<any, any, never>, JobNext, never> {
              const live = yield* tx.doc(LiveDoc, runtime.conversationId)
              links.forget(runtime.taskId)
              // A subagent the harness stopped leaves its question unanswered: its result no longer reaches the job.
              yield* expireApprovals(tx, runtime.conversationId, runtime.taskId)
              const parent = task.input.parent
              if (parent !== undefined) {
                yield* endJob(tx, idFromNumber(parent), job.task, ended, runtime.now())
              }
              if (ended.status === "completed" && answer !== undefined) {
                yield* endRun(tx, live, runtime.taskId, { status: "done", answer }, api.runOwner)
                return { status: "terminal", outcome: { status: "completed", result: { entryId: answer } } }
              }
              const detail =
                ended.status === "cut off"
                  ? cutOff(task.input.harness)
                  : (ended.summary ?? `The subagent ${ended.status === "stopped" ? "was stopped" : "failed"}`)
              const reason = ended.status === "failed" ? "model_error" : "aborted"
              yield* endRun(tx, live, runtime.taskId, { status: "unanswered", reason, detail }, api.runOwner)
              return {
                status: "terminal",
                outcome: { status: "failed", error: { message: detail, detail: { reason } } },
              }
            }),
          )
        }),
    },
    abort: (task, runtime) =>
      Effect.gen(function* () {
        const api = yield* TaskServices
        const live = links.linked(runtime.taskId)
        // The harness is told to stop the subagent, as a person stopped it; a stop that fails leaves nothing to wait for.
        const ended = live
          ? yield* Effect.orElseSucceed(
              Effect.flatMap(Deferred.await(links.link(runtime.taskId)), ({ job }) => Effect.tryPromise(job.stop)),
              () => undefined,
            )
          : undefined
        yield* endAborted(links, task.input, runtime, api, live, ended)
      }),
  })

/** Owns a subagent's conversation in its parent, in the background: completes at once, and holds `completing` while the job works. */
export const JobAnchor: AnyTask<TaskServices> = defineTask<null, { readonly phase: "done" }, null, TaskServices>({
  name: JOB_ANCHOR_KIND,
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: (_task, runtime) =>
      runtime.commit(() => Effect.succeed({ status: "terminal", outcome: { status: "completed", result: null } })),
  },
  abort: (_task, runtime) =>
    runtime.commit(() => Effect.succeed({ status: "terminal", outcome: { status: "aborted" } })),
})
