// What a harness process and the tasks of its jobs share in memory: each job's frames, in the order the process
// read them, and the callbacks the harness makes for it. Neither survives a restart, which abandons
// the job tasks with the process.
import type { JobEnd } from "@sigma/harness"
import { Deferred, Effect } from "effect"
import type { Callbacks, Frame } from "./adapter.ts"
import { Inbox } from "./inbox.ts"
import type { TranscriptScope } from "./transcript.ts"

/** What a job's task takes in turn: a frame of its subagent, or its end when the process ends first. */
export type JobItem = { readonly frame: Frame } | { readonly end: JobEnd }

/** What a job ends with when its process ends before the harness said the job did (D6). */
export const ENDED_WITH_PROCESS: JobEnd = { status: "cut off" }

/** What the harness said of a job as it started it. */
export type JobStart = {
  readonly kind: "agent" | "command"
  readonly title: string
  /** The call that started it. */
  readonly call: string
  /** The main loop started it, not a subagent. */
  readonly top: boolean
  /**
   * Background work the main loop started, or work of its own the harness moved there (`job-moved`): its parent's jobs
   * document holds it, and its end is reported (D3).
   */
  readonly reported: boolean
}

/** One subagent or background command the harness started, as its process routes to it. */
export class Job {
  /** Its frames, then its end; its task reads them once it runs. */
  readonly inbox = new Inbox<JobItem>()
  /** The callbacks of its task, which the harness's callbacks for the subagent wait for. */
  readonly callbacks = Deferred.makeUnsafe<Callbacks>()
  /** What its `task_started` said, once the process read it. */
  start: JobStart | undefined
  /** A subagent's conversation, once a conversation hosts it. */
  conversation: number | undefined
  /** The `hosted.job` task that writes a subagent's conversation, once a conversation hosts it. */
  hostedBy: number | undefined
  /** What the harness said of its end, once it did. */
  ended: JobEnd | undefined
  /** Sigma asked the harness to stop it: the stop tells its end, so the harness's word of it is not reported again. */
  stopped = false
  /** Asks the harness to stop the job, unless it said the job ended: then that end, whose report it gave already. */
  readonly stop: () => Promise<JobEnd | undefined>

  constructor(
    /** The harness's id of the job's task, which a subagent's callbacks name as their agent. */
    readonly task: string,
    stop: () => Promise<void>,
  ) {
    this.stop = async () => {
      if (this.ended !== undefined) return this.ended
      this.stopped = true
      await stop()
      return undefined
    }
  }
}

/** What the conversation that hosts a job hands its task: the job, and what its subagent works with (the host's). */
export type Hosted = {
  readonly job: Job
  readonly from: Pick<TranscriptScope, "agent" | "adapter" | "provider" | "modelId" | "hosting" | "started">
}

/** A command's end: the harness's word for it, or its process's end. */
export const commandEnd = (job: Job) =>
  Effect.gen(function* () {
    const items = job.inbox[Symbol.asyncIterator]()
    for (;;) {
      const next = yield* Effect.promise(() => items.next())
      if (next.done) return ENDED_WITH_PROCESS
      if ("end" in next.value) return next.value.end
    }
  })
