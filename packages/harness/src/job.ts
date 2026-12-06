// A job sigma runs, and the job task of a command: `command`, a background, conversation-owned task that holds one
// command's job until it ends, whoever runs the command. It waits on its link, the in-memory handle to the running work
// with its end and its stop, and ends the job in the conversation's `jobs` as the link says. An abort stops the work
// through the link and tells the conversation it was stopped, as a write that starts no run, unless the work had ended
// already: then it ends the job as the work said. A job task with no link, as after a restart, knows its work is gone,
// and ends the job cut off.
// `startJob` starts a tool's work as a job of the engine: one commit makes the job task and its record, and the work
// runs on in a fiber no tool task owns. A job sigma runs tells its conversation it ended in the commit that ends it.
import type { ExecutionEnv, ShellOutputSkip, ShellOutputWindow } from "@sigma/env"
import {
  type ConversationId,
  defineTask,
  type NextTaskState,
  type TaskId,
  type TaskOutcome,
  type TaskRuntime,
  type Tx,
} from "@sigma/kernel"
import type { TextContent } from "@sigma/models"
import { Cause, Deferred, Effect, Exit, Fiber } from "effect"
import { endJob, type JobEnd, type JobReport, JobsDoc, endStopped, recordJob, reportOf, SIGMA_JOBS } from "./jobs.ts"
import { OutputBuffer, type OutputLimits } from "./output.ts"
import { TaskServices } from "./services.ts"
import { renderDiagnostics } from "./tool.ts"
import type { ToolDiagnostic, ToolExecutionResult } from "./types.ts"

export const COMMAND_KIND = "command"

/** A job's running work, as its job task reaches it: how it ends, and how to stop it. */
export type JobLink = {
  readonly end: Effect.Effect<JobEnd>
  /** Asks the work to stop: nothing once it stopped, or the end the work had already said, which its stop missed. */
  readonly stop: () => Promise<JobEnd | undefined>
}

/** The link of each job task, by the task's id. Nothing here survives a restart, which is how a job task knows. */
export class JobLinks<L = JobLink> {
  readonly #links = new Map<TaskId, Deferred.Deferred<L>>()

  /** The link of the task `id`, given by whichever side comes first: the work that links it, or the task. */
  link(id: TaskId): Deferred.Deferred<L> {
    let link = this.#links.get(id)
    if (link === undefined) this.#links.set(id, (link = Deferred.makeUnsafe<L>()))
    return link
  }

  /** Whether the task `id` has its link: a restart forgot every link. */
  linked(id: TaskId): boolean {
    return Deferred.isDoneUnsafe(this.link(id))
  }

  forget(id: TaskId): void {
    this.#links.delete(id)
  }
}

/**
 * Tells a conversation that a job sigma ran ended, other than by a stop, in the commit that ends the job, under
 * `requestId` so it is told once: as input that steers a working run and starts one in an idle conversation (D4).
 */
export type JobTeller = (tx: Tx, report: JobReport, requestId: string) => Effect.Effect<void, unknown>

/** `task`: the job's id in the conversation's `jobs`. */
type CommandInput = { task: string }
type CommandCheckpoint = { phase: "wait" }
type CommandNext = NextTaskState<CommandCheckpoint, null>
type CommandRuntime = TaskRuntime<CommandInput, CommandCheckpoint, null>

/**
 * Ends the job as `end` says. A stop tells the conversation as a write, whoever ran the job; any other end of a job sigma
 * ran tells it as input, through the host's `jobEnded`.
 */
const endCommand = (runtime: CommandRuntime, input: CommandInput, end: JobEnd, outcome: TaskOutcome<null>) =>
  Effect.gen(function* () {
    const api = yield* TaskServices
    const tell = yield* api.jobEnded(runtime.conversationId)
    const conversation = end.status === "stopped" ? yield* api.conversation(runtime.conversationId) : undefined
    yield* runtime.commit((tx) =>
      Effect.gen(function* (): Generator<Effect.Effect<any, any, never>, CommandNext, never> {
        api.jobLinks.forget(runtime.taskId)
        if (conversation !== undefined) yield* endStopped(tx, conversation, input.task, runtime.now())
        else {
          const job = yield* endJob(tx, runtime.conversationId, input.task, end, runtime.now())
          if (job?.by === SIGMA_JOBS) yield* tell(tx, reportOf(job), `job:${runtime.taskId}`)
        }
        return { status: "terminal", outcome }
      }),
    )
  })

/**
 * The job task of a command: ends its job in the conversation's `jobs` when the command ends, or as it is stopped. It
 * finds its link in the engine's `jobLinks`, whoever runs the command.
 */
export const CommandTask = defineTask<CommandInput, CommandCheckpoint, null, TaskServices>({
  name: COMMAND_KIND,
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (task, runtime) =>
      Effect.gen(function* () {
        const links = (yield* TaskServices).jobLinks
        const link = yield* Deferred.await(links.link(runtime.taskId))
        const ended = yield* link.end
        yield* endCommand(runtime, task.input, ended, { status: "completed", result: null })
      }),
  },
  abort: (task, runtime) =>
    Effect.gen(function* () {
      const links = (yield* TaskServices).jobLinks
      const live = links.linked(runtime.taskId)
      // The work is told to stop, as a person stopped it; a stop that fails stops nothing more to wait for.
      const ended = live
        ? yield* Effect.orElseSucceed(
            Effect.flatMap(Deferred.await(links.link(runtime.taskId)), (link) => Effect.tryPromise(link.stop)),
            () => undefined,
          )
        : undefined
      const end: JobEnd = !live ? { status: "cut off" } : (ended ?? { status: "stopped" })
      yield* endCommand(runtime, task.input, end, { status: "aborted" })
    }),
})

/** What a job's work reports to, as a call's work reports to its api: its output and remarks, and its file. */
export interface JobSink {
  /** Built for the call that started the work; `undefined` without an environment. */
  readonly env: ExecutionEnv | undefined
  output(chunk: string | Uint8Array, skipped?: ShellOutputSkip): void
  readonly outputWindow: ShellOutputWindow | undefined
  retainedOutput(): { readonly text: string; readonly truncated: boolean }
  diagnostic(diagnostic: ToolDiagnostic): void
  /** The file the whole output goes to from its first byte, for a job; absent for the work of a call. */
  readonly outputFile?: string | undefined
}

/** What a tool asks of `ToolExecutionApi.job`: its job's kind and title, and whether it is a job from its start. */
export type JobSpec = { readonly kind: "command"; readonly title: string; readonly start: boolean }

/** What a call that started a job tells programs and UIs of it: the job's id and its output file. */
export type StartedJob = { readonly job: string; readonly output?: string }

/** Where a job starts from: the conversation and call that start it, and the call's commit and output limits. */
export type JobOrigin = {
  readonly conversationId: ConversationId
  readonly callId: string
  readonly env: ExecutionEnv | undefined
  readonly limits: OutputLimits
  readonly outputWindow: ShellOutputWindow | undefined
  readonly links: JobLinks
  readonly commit: (change: (tx: Tx) => Effect.Effect<void, unknown>) => Effect.Effect<void, unknown>
}

/**
 * Starts `work` as a job: one commit makes its job task and its record, then the work runs in a fiber no tool task owns,
 * linked to the job task, which ends the job as the work ends. The call's result says the job started, with its id
 * and output file in its details. A job sigma runs is numbered in its conversation, 1 and up, so a model reads and
 * names it easily.
 */
export const startJob = (
  origin: JobOrigin,
  spec: JobSpec,
  work: (sink: JobSink) => Effect.Effect<ToolExecutionResult, unknown>,
): Effect.Effect<ToolExecutionResult, unknown> =>
  Effect.gen(function* () {
    const { env, limits } = origin
    const file = env === undefined ? undefined : yield* env.createTempFile({ prefix: "sigma-job-", suffix: ".log" })
    const buffer = new OutputBuffer(limits)
    const diagnostics: ToolDiagnostic[] = []
    const sink: JobSink = {
      env,
      output: (chunk, skipped) => {
        buffer.push(chunk, skipped)
      },
      outputWindow: origin.outputWindow,
      retainedOutput: () => {
        const retained = buffer.snapshot()
        return { text: retained.text, truncated: retained.droppedBytes > 0 }
      },
      diagnostic: (diagnostic) => {
        diagnostics.push(diagnostic)
      },
      outputFile: file,
    }
    // The job's record, its work and its link are made as one step: an interrupt between them would leave a job no work
    // ends, or work no stop reaches.
    const job = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let taskId: TaskId | undefined
        let job = ""
        yield* origin.commit((tx) =>
          Effect.gen(function* () {
            const jobs = (yield* tx.doc(JobsDoc, origin.conversationId)).jobs
            let number = Object.keys(jobs).length + 1
            while (jobs[String(number)] !== undefined) number++
            job = String(number)
            taskId = yield* tx.createTask(
              CommandTask,
              { task: job },
              {
                ownership: { kind: "conversation" },
                conversationId: origin.conversationId,
                background: true,
                abandonOnRestart: true,
              },
            )
            yield* recordJob(tx, origin.conversationId, {
              task: job,
              by: SIGMA_JOBS,
              kind: spec.kind,
              title: spec.title,
              call: origin.callId,
              taskId: Number(taskId),
              state: "working",
              ...(file === undefined ? {} : { output: file }),
            })
          }),
        )
        // The work itself stays interruptible, so its stop reaches it.
        const fiber = yield* Effect.forkDetach(restore(work(sink)))
        yield* Deferred.succeed(origin.links.link(taskId!), {
          end: Effect.map(Fiber.await(fiber), (exit) => jobEnd(spec, exit, buffer, diagnostics)),
          // Work that ended before its stop reached it ends as it said; its job task tells that end.
          stop: () =>
            Effect.runPromise(
              Effect.map(Effect.andThen(Fiber.interrupt(fiber), Fiber.await(fiber)), (exit) =>
                Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                  ? undefined
                  : jobEnd(spec, exit, buffer, diagnostics),
              ),
            ),
        })
        return job
      }),
    )
    const where = file === undefined ? "" : ` Its output is written to ${file}.`
    const started: StartedJob = { job, ...(file === undefined ? {} : { output: file }) }
    return {
      output: [
        { type: "text", text: `Started in the background as job ${job}.${where} You will get a message when it ends.` },
      ],
      details: started,
    } satisfies ToolExecutionResult
  })

/**
 * How the work of a job ended, as its report tells it: completed or failed, with the end of its output and the remarks a
 * call's result would carry, such as its exit code, a time limit, or where the whole output is. An interruption is the
 * job's stop.
 */
const jobEnd = (
  spec: JobSpec,
  exit: Exit.Exit<ToolExecutionResult, unknown>,
  buffer: OutputBuffer,
  diagnostics: readonly ToolDiagnostic[],
): JobEnd => {
  if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return { status: "stopped" }
  const result: ToolExecutionResult = Exit.isSuccess(exit)
    ? exit.value
    : {
        isError: true,
        diagnostics: [{ severity: "error", code: "tool_error", message: errorText(Cause.squash(exit.cause)) }],
      }
  const status = result.isError === true ? "failed" : "completed"
  const retained = buffer.snapshot()
  const output =
    result.output === undefined
      ? retained.text
      : result.output.flatMap((item) => (item.type === "text" ? [(item as TextContent).text] : [])).join("")
  const remarks: ToolDiagnostic[] = [...diagnostics, ...(result.diagnostics ?? [])]
  if (result.output === undefined && retained.droppedBytes > 0) {
    remarks.unshift({
      severity: "warn",
      code: "truncated",
      message: `Output truncated to its end: ${retained.droppedLines} lines, ${retained.droppedBytes} bytes dropped`,
    })
  }
  const parts = [`The background ${spec.kind} "${spec.title}" ${status}.`]
  if (output !== "") parts.push(output.endsWith("\n") ? output.slice(0, -1) : output)
  if (remarks.length > 0) parts.push(renderDiagnostics(remarks))
  return { status, summary: parts.join("\n") }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
