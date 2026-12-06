// `bash` and `powershell`. Derived from pi-durable's `src/tools/bash.ts` (earendil-works/pi, packages/durable, commit
// 7d073328e), under the MIT license in this package's LICENSE (Copyright 2025 Mario Zechner).
import type { ExecutionError, ShellExecResult } from "@sigma/env"
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from "@sigma/env/truncate"
import {
  defineTool,
  type JobSink,
  type StartedJob,
  type ToolExecutionApi,
  type ToolExecutionResult,
} from "@sigma/harness"
import { bool, num, obj, opt, type Static, str } from "@sigma/schema"
import { Effect, Exit } from "effect"
import { requireEnv } from "./environment.ts"

const MAX_TIMEOUT_SECONDS = 2_147_483_647 / 1000

/**
 * How long a command may run when the call gives no `timeout`: a tripwire past every healthy command, so only a stuck
 * one reaches it. Measured on 2026-11-14 over 172,222 completed Bash calls in 3,233 Claude Code transcripts on one Mac
 * (`~/.claude/projects`, copied first): p99 is 182 s, p99.9 is 601 s, and the longest runs end at 600-623 s because
 * Claude Code kills a command at its own 600 s cap (499 results say "timed out"), so 600 s is where the data stops, not
 * the longest command. 1800 s is three times that. A legitimate command that needs longer passes `timeout`.
 */
const DEFAULT_TIMEOUT_SECONDS = 1800

const background = opt(
  bool({
    description:
      "Set to true to start the command in the background and go on at once. You get a message when it ends. Its output is written to a file the result names. Use it for servers and long builds you do not need to wait for. It is stopped after its timeout, " +
      `${DEFAULT_TIMEOUT_SECONDS} seconds by default; pass timeout, in seconds, for one that must run longer.`,
  }),
)

// Open objects, as the tools accepted extra arguments when their schemas were TypeBox's.
const bashSchema = obj(
  {
    command: str({ description: "Bash command to execute" }),
    timeout: opt(num({ description: `Timeout in seconds (optional, default ${DEFAULT_TIMEOUT_SECONDS})` })),
    background,
  },
  { open: true },
)

const powershellSchema = obj(
  {
    command: str({ description: "PowerShell command to execute" }),
    timeout: opt(num({ description: `Timeout in seconds (optional, default ${DEFAULT_TIMEOUT_SECONDS})` })),
    background,
  },
  { open: true },
)

/** What a program that calls `bash` or `powershell` receives. */
const shellStructuredOutputSchema = obj(
  {
    output: str({ description: "Combined stdout and stderr: the retained tail, as the model sees it" }),
    truncated: bool({ description: "Whether earlier output was dropped" }),
    fullOutputPath: opt(
      str({ description: "File with the complete output, when it was spilled or the command is a job" }),
    ),
    exitCode: opt(num({ description: "Absent for a command that became a job" })),
    job: opt(str({ description: "The job the command runs as, when it started in the background or was moved there" })),
  },
  { open: true },
)

export type BashToolInput = Static<typeof bashSchema>
export type PowerShellToolInput = Static<typeof powershellSchema>
export type ShellStructuredOutput = Static<typeof shellStructuredOutputSchema>

/** A command about to run, which `prepare` may change: the script, its working directory and environment. */
export interface BashExecution {
  command: string
  cwd: string
  env: Record<string, string>
  inheritEnv: boolean
}

export type BashPrepare = (execution: BashExecution, api: ToolExecutionApi) => Effect.Effect<void, unknown>

export interface BashToolOptions {
  /** Lines run before each command. */
  commandPrefix?: string
  prepare?: BashPrepare
  /** Seconds a command may run when the call gives no `timeout`; default `DEFAULT_TIMEOUT_SECONDS`. */
  defaultTimeout?: number
}

export interface PowerShellToolOptions extends BashToolOptions {
  /** PowerShell programs to try in order; default `pwsh`, then `powershell`. A program that cannot start is skipped. */
  programs?: readonly string[]
}

const validateTimeout = (timeout: number | undefined): Effect.Effect<void, Error> => {
  if (timeout === undefined) return Effect.void
  if (!Number.isFinite(timeout) || timeout <= 0) {
    return Effect.fail(new Error("Invalid timeout: must be a finite number of seconds"))
  }
  if (timeout > MAX_TIMEOUT_SECONDS) {
    return Effect.fail(new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`))
  }
  return Effect.void
}

/** The execution of one call: the command with its prefix, in the environment's working directory, then `prepare`. */
const prepareExecution = (command: string, options: BashToolOptions | undefined, api: ToolExecutionApi) =>
  Effect.gen(function* () {
    const execution: BashExecution = {
      command: options?.commandPrefix ? `${options.commandPrefix}\n${command}` : command,
      cwd: (yield* requireEnv(api)).cwd,
      env: {},
      inheritEnv: true,
    }
    if (options?.prepare !== undefined) yield* options.prepare(execution, api)
    return execution
  })

/**
 * Runs each command form in turn until one starts, streaming output to `sink.output()` within the retained window, and
 * turns the result into the tool's result: a spill diagnostic, an error result for a nonzero exit, and a failure for a
 * timeout, which names the limit and, for the default or a job, the `timeout` argument that raises it. The structured
 * output repeats the retained output with the exit code. A job's whole output goes to its file from the first byte.
 */
const runCommand = (
  commands: readonly (string | readonly string[])[],
  execution: BashExecution,
  timeout: number,
  sink: JobSink,
  explicit: boolean,
) =>
  Effect.gen(function* () {
    const env = yield* requireEnv(sink)
    let exit: Exit.Exit<ShellExecResult, ExecutionError> | undefined
    for (const command of commands) {
      exit = yield* Effect.exit(
        env.exec(command, {
          cwd: execution.cwd,
          env: execution.env,
          inheritEnv: execution.inheritEnv,
          timeout,
          onOutput: (text, info) => sink.output(text, info.skipped),
          // A command a person may move names its file when the move asks, whatever its output so far.
          spill:
            sink.outputFile === undefined
              ? {
                  afterBytes: DEFAULT_MAX_BYTES,
                  afterLines: DEFAULT_MAX_LINES,
                  ...(sink.wantsFile === undefined ? {} : { now: sink.wantsFile }),
                }
              : { file: sink.outputFile },
          ...(sink.fileAt === undefined ? {} : { onSpill: sink.fileAt }),
          // An environment may then omit output outside the retained tail and report the omission.
          ...(sink.outputWindow === undefined ? {} : { window: sink.outputWindow }),
        }),
      )
      // A program that could not start produced no output; the next form may.
      if (Exit.isSuccess(exit) || spawnFailed(exit) === false) break
    }
    if (exit === undefined) return yield* Effect.fail(new Error("No command to run"))
    if (Exit.isFailure(exit)) {
      const error = failure(exit)
      if (error === undefined) return yield* Effect.failCause(exit.cause)
      if (error.spillPath !== undefined) spilled(sink, error.spillPath)
      if (error.code === "timeout") {
        return yield* Effect.fail(new Error(timedOut(timeout, sink.outputFile !== undefined ? "job" : explicit)))
      }
      if (error.code === "aborted") return yield* Effect.fail(new Error("Command aborted"))
      return yield* Effect.fail(error)
    }
    const { exitCode, spillPath } = exit.value
    if (spillPath !== undefined) spilled(sink, spillPath)
    const retained = sink.retainedOutput()
    const structuredOutput: ShellStructuredOutput = {
      output: retained.text,
      truncated: retained.truncated,
      ...(spillPath === undefined ? {} : { fullOutputPath: spillPath }),
      exitCode,
    }
    if (exitCode === 0) return { structuredOutput } satisfies ToolExecutionResult
    return {
      structuredOutput,
      isError: true,
      diagnostics: [{ severity: "error", code: "exit_code", message: `Command exited with code ${exitCode}` }],
    } satisfies ToolExecutionResult
  })

/** A command that ran into its limit says which limit it was and, for the default or a job's, how to raise it. */
const timedOut = (timeout: number, limit: boolean | "job") =>
  limit === "job"
    ? `Command was stopped at its time limit of ${timeout} seconds; pass the timeout argument, in seconds, to allow a command longer`
    : `Command timed out after ${timeout} seconds` +
      (limit ? "" : ". That is the default limit; pass the timeout argument, in seconds, to allow a command longer")

const failure = (exit: Exit.Failure<unknown, ExecutionError>): ExecutionError | undefined => {
  const reason = exit.cause.reasons[0]
  return reason?._tag === "Fail" ? reason.error : undefined
}

const spawnFailed = (exit: Exit.Exit<unknown, ExecutionError>) =>
  Exit.isFailure(exit) && failure(exit)?.code === "spawn_error"

const spilled = (sink: JobSink, path: string) =>
  sink.diagnostic({ severity: "info", code: "full_output", message: `Full output: ${path}` })

/**
 * Runs the command as the call's work, which a person may move to the background while it runs, or with `background`
 * as a job from its start. Its time limit is the call's either way, like any command's (D7). The structured output of
 * a call whose command became a job names the job and its file.
 */
const run = (
  api: ToolExecutionApi,
  command: string,
  args: { readonly timeout?: number; readonly background?: boolean },
  work: (sink: JobSink) => Effect.Effect<ToolExecutionResult, unknown>,
) =>
  Effect.gen(function* () {
    const result = yield* api.job({ kind: "command", title: command, start: args.background === true }, work)
    const started = result.details as StartedJob | undefined
    if (started?.job === undefined) return result
    // A started job's output is what its result says of it; a moved one's is what the command wrote before the move.
    const retained = started.movedBy === undefined ? undefined : api.retainedOutput()
    const text = (result.output ?? []).flatMap((item) => (item.type === "text" ? [item.text] : [])).join("")
    const structuredOutput: ShellStructuredOutput = {
      output: retained?.text ?? text,
      truncated: retained?.truncated ?? false,
      job: started.job,
      ...(started.output === undefined ? {} : { fullOutputPath: started.output }),
    }
    return { ...result, structuredOutput } satisfies ToolExecutionResult
  })

/**
 * Runs a command through the environment's shell. Its output streams to `api.output()`, where the Harness keeps the
 * tail within the default limits; the result content is that retained output. The retained window goes to the
 * environment, which may omit output outside it and report how much it omitted, so dropped counts stay exact. Output
 * beyond the limits is spilled to a file whose path is reported as a diagnostic. A nonzero exit is an error result with
 * the exit code; a timeout fails, which makes an error result that still carries the output and diagnostics. Programs
 * get `{ output, truncated, fullOutputPath?, exitCode }`.
 */
export function createBashTool(options?: BashToolOptions) {
  return defineTool({
    name: "bash",
    description: `Execute a bash command in the current working directory. Returns combined stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds (default ${DEFAULT_TIMEOUT_SECONDS}).`,
    parameters: bashSchema,
    structuredOutputSchema: shellStructuredOutputSchema,
    outputLimits: { retain: "tail" },
    execute: (args: BashToolInput, api: ToolExecutionApi) =>
      Effect.gen(function* () {
        yield* validateTimeout(args.timeout)
        const execution = yield* prepareExecution(args.command, options, api)
        const timeout = args.timeout ?? options?.defaultTimeout ?? DEFAULT_TIMEOUT_SECONDS
        return yield* run(api, args.command, args, (sink) =>
          runCommand([execution.command], execution, timeout, sink, args.timeout !== undefined),
        )
      }),
  })
}

const stopJobSchema = obj({
  job: str({ description: "The job's id, as the result that started it in the background said" }),
})

export type StopJobToolInput = Static<typeof stopJobSchema>

/**
 * Stops a job of the conversation, such as a command started with `background`, as a person's stop does: its job ends
 * stopped and its report joins the conversation without starting a run. A job that is not working is refused.
 */
export function createStopJobTool() {
  return defineTool({
    name: "stop_job",
    description:
      "Stop a command you started in the background, by the job id its result gave. Whatever it wrote stays in its output file.",
    parameters: stopJobSchema,
    execute: (args: StopJobToolInput, api: ToolExecutionApi) =>
      // A job that ended on its own before the stop reached it says so: its report tells how.
      Effect.map(api.stopJob(args.job), (job) => ({
        output: [
          {
            type: "text",
            text:
              job.state === "stopped"
                ? `Stopped job ${job.task}.`
                : `Job ${job.task} ended before the stop reached it: ${job.state}.`,
          },
        ],
      })) satisfies Effect.Effect<ToolExecutionResult, unknown>,
  })
}

/** Output in UTF-8 whatever the console's code page, as the coding agent's `powershell` tool does. */
const UTF8_OUTPUT = "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}"
const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"] as const

/**
 * Runs a PowerShell command, like `bash` but through PowerShell instead of the environment's shell: `pwsh` (PowerShell
 * 7), else Windows PowerShell, started directly with the command as an argument, so no other shell parses it.
 */
export function createPowerShellTool(options?: PowerShellToolOptions) {
  const programs = options?.programs ?? ["pwsh", "powershell"]
  return defineTool({
    name: "powershell",
    description: `Execute a PowerShell command in the current working directory. Returns combined stdout and stderr. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds (default ${DEFAULT_TIMEOUT_SECONDS}).`,
    parameters: powershellSchema,
    structuredOutputSchema: shellStructuredOutputSchema,
    outputLimits: { retain: "tail" },
    execute: (args: PowerShellToolInput, api: ToolExecutionApi) =>
      Effect.gen(function* () {
        yield* validateTimeout(args.timeout)
        const execution = yield* prepareExecution(args.command, options, api)
        const script = `${UTF8_OUTPUT}\n${execution.command}`
        const commands = programs.map((program) => [program, ...POWERSHELL_ARGS, script])
        const timeout = args.timeout ?? options?.defaultTimeout ?? DEFAULT_TIMEOUT_SECONDS
        return yield* run(api, args.command, args, (sink) =>
          runCommand(commands, execution, timeout, sink, args.timeout !== undefined),
        )
      }),
  })
}
