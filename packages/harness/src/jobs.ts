// A conversation's jobs: work that can outlive the run that started it, whoever runs it. The `jobs` document holds
// them for the timeline and the count, and the `job_report` entry tells the conversation one ended. A report is the
// job's end told to its conversation: whoever read the end commits it, an idle conversation gets it as input that
// starts a run, and a job cut off gets it from its job task.
import type { ConversationId, JsonObject, Tx } from "@sigma/kernel"
import { defineDoc } from "@sigma/kernel"
import { Effect } from "effect"
import type { Author } from "./approvals.ts"
import type { ConversationHandle } from "./services.ts"

/** How a job stands: working, ended as whoever ran it said, stopped by a person, or ended with its process. */
export type JobState = "working" | "done" | "failed" | "stopped" | "cut off"

/** How a job ended: as whoever ran it said, or cut off with the process that ran it before it said. */
export type JobEnd =
  | { readonly status: "completed" | "failed" | "stopped"; readonly summary?: string }
  | { readonly status: "cut off" }

/** One job as its conversation knows it. */
export type JobRecord = {
  /** The job's id: the harness's task id. */
  task: string
  /** Who runs it: the harness's name. */
  by: string
  kind: "agent" | "command"
  /** The call's description of its work: an Agent call's description, or the command. */
  title: string
  /** The call that started it. */
  call: string
  /** A subagent's own conversation. */
  conversation?: number
  /** The job task that holds it, which an abort stops. */
  taskId: number
  state: JobState
  /** What whoever ran it said of its end. */
  summary?: string
  /** Who asked to stop it, once someone did. */
  stoppedBy?: Author
}

export const JOBS_KIND = "jobs"

/** A conversation's jobs by id, in the order they started. */
export const JobsDoc = defineDoc<{ jobs: Record<string, JobRecord> }>({
  kind: JOBS_KIND,
  version: 1,
  scope: "conversation",
  history: "latest",
  // A fork starts without its parent's jobs: they work for the parent.
  fork: "initial",
  initial: () => ({ jobs: {} }),
  checkpointWhen: () => true,
})

export const JOB_REPORT_KIND = "job_report"

/** What a `job_report` entry holds besides its text, which is its user message. */
export type ReportData = {
  job: string
  by: string
  kind: JobRecord["kind"]
  title: string
  call: string
  conversation?: number
  status: Exclude<JobState, "working">
  /** Who stopped it, for a job that ended stopped. */
  stoppedBy?: Author
}

/** One job's end, as a run commits it or a wake submits it; one with no data stands for no job. */
export type JobReport = { readonly text: string; readonly data?: ReportData }

const NOUN = { agent: "agent", command: "command" } as const

const VERB = { done: "completed", failed: "failed", stopped: "was stopped" } as const

/**
 * What the conversation is told of a job's end. A command's summary of how it ran to its end says it already, as
 * whoever ran it words it; a subagent's summary is its answer, told after its title.
 */
export const reportOf = (job: Omit<JobRecord, "taskId">): JobReport => {
  const status = job.state === "working" ? "done" : job.state
  const named = `The background ${NOUN[job.kind]} "${job.title}"`
  const stopped = job.stoppedBy === undefined ? VERB.stopped : `was stopped by ${job.stoppedBy.name}`
  const text =
    status === "cut off"
      ? `${named} was cut off: ${job.by} ended before it did.`
      : job.kind === "command"
        ? status !== "stopped" && job.summary
          ? job.summary
          : `${named} ${status === "stopped" ? stopped : VERB[status]}.`
        : `${named} ${status === "stopped" ? stopped : VERB[status]}${job.summary ? `: ${job.summary}` : "."}`
  return {
    text,
    data: {
      job: job.task,
      by: job.by,
      kind: job.kind,
      title: job.title,
      call: job.call,
      ...(job.conversation === undefined ? {} : { conversation: job.conversation }),
      status,
      ...(status === "stopped" && job.stoppedBy !== undefined ? { stoppedBy: job.stoppedBy } : {}),
    },
  }
}

/** The entry that tells `report`: its text is the user message the model reads. */
const reportEntry = (report: JobReport, now: number) => ({
  kind: JOB_REPORT_KIND,
  ...(report.data === undefined ? {} : { data: report.data as unknown as JsonObject }),
  model: [{ role: "user", content: report.text, timestamp: now } as unknown as JsonObject],
})

/** Appends `report` to the conversation, as the run that read it or a cut-off job's task does. */
export const appendReport = (tx: Tx, conversationId: ConversationId, report: JobReport, now: number) =>
  tx.appendEntry(conversationId, reportEntry(report, now))

/** Records a job in its conversation's document. */
export const recordJob = (tx: Tx, conversationId: ConversationId, job: JobRecord) =>
  Effect.map(tx.doc(JobsDoc, conversationId), (doc) => {
    doc.jobs[job.task] = job
  })

/**
 * Ends the job `task` in its conversation's document as `end` says; nothing for a job the document does not hold. A
 * job cut off tells its conversation in a report; a job whoever ran it ended is reported by whoever read its end.
 */
export const endJob = (tx: Tx, conversationId: ConversationId, task: string, end: JobEnd, now: number) =>
  Effect.gen(function* () {
    const doc = yield* tx.doc(JobsDoc, conversationId)
    const job = doc.jobs[task]
    if (job === undefined) return
    job.state = end.status === "completed" ? "done" : end.status
    if (end.status !== "cut off" && end.summary !== undefined) job.summary = end.summary
    if (end.status === "cut off") yield* appendReport(tx, conversationId, reportOf({ ...job }), now)
  })

/**
 * Ends the job `task` stopped, as a job task's abort does while it still reaches the work, and tells the job's
 * conversation as a write, which starts no run: an idle conversation records the report at once, and a working run
 * places it at its next step (D4 of s-8jhzfg). Nothing for a job that already ended, whose end was told already.
 */
export const endStopped = (tx: Tx, conversation: ConversationHandle, task: string, now: number) =>
  Effect.gen(function* () {
    const job = (yield* tx.doc(JobsDoc, conversation.id)).jobs[task]
    if (job === undefined || job.state !== "working") return
    job.state = "stopped"
    yield* conversation.submit(tx, {
      type: "write",
      requestId: `job:${job.taskId}`,
      entry: reportEntry(reportOf({ ...job }), now),
    })
  })
