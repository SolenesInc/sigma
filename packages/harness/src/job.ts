// The job task of a command: `command`, a background, conversation-owned task that holds one command's job until it
// ends. It waits on its link, the in-memory handle to the running work with its end and its stop, and ends the job in
// the conversation's `jobs` as the link says. An abort stops the work through the link and tells the conversation it
// was stopped, unless the work had ended already: then it ends the job as the work said, which told the conversation
// itself. A job task with no link, as after a restart, knows its work is gone, and ends the job cut off.
import { defineTask, type NextTaskState, type TaskId } from "@sigma/kernel"
import { Deferred, Effect } from "effect"
import { endJob, type JobEnd, endStopped } from "./jobs.ts"
import { TaskServices } from "./services.ts"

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

/** `task`: the job's id in the conversation's `jobs`. */
type CommandInput = { task: string }
type CommandCheckpoint = { phase: "wait" }
type CommandNext = NextTaskState<CommandCheckpoint, null>

/** The job task of a command: ends its job in the conversation's `jobs` when the command ends, or as it is stopped. */
export const makeCommandTask = (links: JobLinks) =>
  defineTask<CommandInput, CommandCheckpoint, null, TaskServices>({
    name: COMMAND_KIND,
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: (task, runtime) =>
        Effect.gen(function* () {
          const link = yield* Deferred.await(links.link(runtime.taskId))
          const ended = yield* link.end
          yield* runtime.commit((tx) =>
            Effect.gen(function* (): Generator<Effect.Effect<any, any, never>, CommandNext, never> {
              links.forget(runtime.taskId)
              yield* endJob(tx, runtime.conversationId, task.input.task, ended, runtime.now())
              return { status: "terminal", outcome: { status: "completed", result: null } }
            }),
          )
        }),
    },
    abort: (task, runtime) =>
      Effect.gen(function* () {
        const api = yield* TaskServices
        const live = links.linked(runtime.taskId)
        // The work is told to stop, as a person stopped it; a stop that fails stops nothing more to wait for.
        const ended = live
          ? yield* Effect.orElseSucceed(
              Effect.flatMap(Deferred.await(links.link(runtime.taskId)), (link) => Effect.tryPromise(link.stop)),
              () => undefined,
            )
          : undefined
        const conversation = yield* api.conversation(runtime.conversationId)
        yield* runtime.commit((tx) =>
          Effect.gen(function* (): Generator<Effect.Effect<any, any, never>, CommandNext, never> {
            links.forget(runtime.taskId)
            const id = task.input.task
            if (!live) yield* endJob(tx, runtime.conversationId, id, { status: "cut off" }, runtime.now())
            else if (ended !== undefined) yield* endJob(tx, runtime.conversationId, id, ended, runtime.now())
            else yield* endStopped(tx, conversation!, id, runtime.now())
            return { status: "terminal", outcome: { status: "aborted" } }
          }),
        )
      }),
  })
