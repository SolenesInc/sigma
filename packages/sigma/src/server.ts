// The server a home runs: one Harness over `kernel.sqlite`, served over the home's socket with the protocol
// (`@sigma/protocol`). Conversations run on the home's providers (`./providers.ts`).
import { join } from "node:path"
import { agyAdapter, clearBridges } from "@sigma/agy"
import { claudeAdapter } from "@sigma/claude"
import { hostedRunTasks, JOB_KIND, JOB_KINDS, makeHostedProcesses } from "@sigma/hosted"
import { CodemodeSandbox } from "@sigma/codemode/sandbox"
import type { ExecutionEnv } from "@sigma/env"
import { LocalExecutionEnv } from "@sigma/env/local"
import type { TargetPool } from "@sigma/env/remote"
import { ProcessRegistry } from "@sigma/env/registry"
import {
  answerApproval,
  appendReport,
  AgentDoc,
  ApprovalsDoc,
  approvalTask,
  approveAutomatically,
  configure,
  COMMAND_KIND,
  ConversationBusy as BusyConversation,
  type Conversation,
  type Submission,
  type ConversationView,
  type ConversationWindow,
  createRegistry,
  type EndedRun,
  type WithdrawnInput,
  InboxDoc,
  type JobReport,
  type Moved,
  JOBS_KIND,
  reportInput,
  SIGMA_JOBS,
  JobsDoc,
  withdrawQueuedInputs,
  type Agent,
  openHarness,
  UsageDoc,
  type Harness,
  LiveDoc,
  type McpServerRef,
} from "@sigma/harness"
import {
  type ConversationId,
  type Cursor,
  type DocumentObservation,
  type DocumentObserver,
  type EntryId,
  idFromNumber,
  openSqliteStorage,
  type SubmissionId,
  type TaskId,
  type TaskRecord,
  type Tx,
} from "@sigma/kernel"
import type { AgentHello } from "@sigma/env/protocol"
import { fromProviders, type ImageContent, type Models } from "@sigma/models"
import type { ImageProcessor } from "@sigma/tools"
import { createNodePhotonImages } from "@sigma/tools/images/node"
import {
  ReadOnlyServer,
  CONFIGURED_KIND,
  ConversationBusy,
  NothingToContinue,
  FellBehind,
  NoSuchSubmission,
  type TaskGraphItem,
  InvalidConversationId,
  InvalidWindow,
  RUN_END_KIND,
  PROTOCOL_VERSION,
  SigmaRpcs,
  MODEL_CHANGED_KIND,
  NoSuchApproval,
  NoSuchConversation,
  NoSuchEntry,
  NoSuchJob,
  JobEnded,
  CannotStopOneJob,
  TakesNoInput,
  TargetUnavailable,
  UnknownProvider,
  type EntryRecord as WireEntry,
  INPUT_KIND,
  type Author,
  STARTED_KIND,
  MCP_UNLISTED_KIND,
  FORKED_KIND,
  INTERRUPTED_KIND,
  CONTINUED_KIND,
  COMPACTION_KIND,
  WITHDRAWN_KIND,
  InvalidMcpServer,
  OWN_MCP_SERVER,
  type View,
  type TimelineItem,
  type TimelineRow,
  type ViewItem,
  type Window,
} from "@sigma/protocol"
import {
  Cause,
  type Clock,
  Console,
  Context,
  type Duration,
  Effect,
  Exit,
  Layer,
  Queue,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect"
import * as RpcServer from "effect/rpc/RpcServer"
import type { ModelAsk } from "./config.ts"
import type { ProviderOptions } from "./providers.ts"
import type { Home } from "./home.ts"
import { Lifetime } from "./lifetime.ts"
import { homeSocketServer } from "./socket.ts"
import { Setup } from "./setup.ts"
import { Connections, connectionsLayer } from "./connections.ts"
import { VERSION } from "./version.ts"
import { chosenNumber, ConversationIdsDoc, kernelNumber, refusedChoice } from "./ids.ts"
import { agentModel, Providers, LastModelDoc, selectionOf } from "./providers.ts"
import { runEphemeral } from "./ephemeral.ts"
import { countStops, restartLimitMessage } from "./restarts.ts"
import { endRun, LastRunEndDoc, switchModel, writeRunEnd } from "./run-end.ts"
import { committedInstalls, committedSignIns } from "./setup-log.ts"
import { codeModeTools, sigmaTools } from "./tools/index.ts"
import { MCP_EXTENSION, mcpTools } from "./tools/mcp.ts"
import type { McpListed } from "./mcp.ts"
import { attachedImages } from "./images.ts"
import {
  AgentsDoc,
  agentTools,
  type AgentTypes,
  interrupt,
  offeredToHarness,
  reporterAwaits,
  stopJob,
  wakeWorker,
  workerJobs,
} from "./agents.ts"
import { followTreeStatus, type TreeStatuses } from "./status.ts"
import {
  attachedSkills,
  skillNames,
  toldOfWorkspace,
  userInput,
  type Workspace,
  workspaceInstructions,
} from "./workspace.ts"
import { projectDefaultModel } from "./config.ts"
import {
  envOn,
  forgetReaching,
  isLocal,
  openTargets,
  ReachingDoc,
  reachingIn,
  recordTarget,
  retellTarget,
  targetLoop,
  targetNotice,
  targetSection,
} from "./targets.ts"
import { lineageOf, listConversations, rootName, titleOf, wireId } from "./conversations.ts"
import { makeMcpServers, type McpServers } from "./mcp.ts"
import { readableNdJsonRpc } from "./wire-errors.ts"
import { diffTimeline } from "./timeline/diff.ts"
import {
  joinedCall,
  openCalls,
  type ProjectOptions,
  projectRows,
  projectTimeline,
  type Source,
  type SourceEntry,
} from "./timeline/project.ts"

/** Tells a conversation the jobs `reports` ended, in the commit `tx`, under `requestId` when a rerun could tell it again. */
type JobsTeller = (tx: Tx, reports: ReadonlyArray<JobReport>, requestId?: string) => Effect.Effect<void, unknown>

/**
 * The changes one watch may hold unread before it ends with `FellBehind` (D10); the connection stays open. Receipt: 1,500
 * prompts submitted 100 at a time to one conversation, a client that reads peaked at 34 queued changes; 300 at a time,
 * at 64. Past this the client is told it fell behind at its next read, and watches again from the position it holds.
 */
export const CONNECTION_QUEUE = 4096

/** The server's watch limit: CONNECTION_QUEUE unless a test needs a client to fall behind sooner. */
const ConnectionQueue = Context.Reference<number>("sigma/ConnectionQueue", { defaultValue: () => CONNECTION_QUEUE })

/**
 * The home's Harness, and the runs the server stopped too often in a row (D12): counted as it opens, before anything
 * runs, and ended `restart_limit` once scheduling resumes.
 */
export type KernelHarnessService = {
  readonly home: Home
  readonly harness: Harness
  readonly stoppedTooOften: Map<ConversationId, number>
  readonly status: TreeStatuses
  /** Prepares the images `read` returns and people attach. */
  readonly images: ImageProcessor
  readonly models: Models
  /** Opened read-only: it shows the home and changes nothing. */
  readonly readOnly: boolean
  /** The channel to each target its conversations act on. */
  readonly targets: TargetPool
  /** The environment of a conversation with this agent state, on its target. */
  readonly envOf: (agent: { readonly cwd?: string; readonly target?: string }) => ExecutionEnv
  /** Where a conversation with this agent state works, read through `env`. */
  readonly workspaceOf: (
    agent: { readonly cwd?: string; readonly target?: string },
    env: ExecutionEnv,
    conversation?: ConversationId,
  ) => Workspace
  /** The MCP servers connected clients register, which conversations name. */
  readonly mcpServers: McpServers
  /** Whether the harness that runs a job, by its name, can stop it alone, as its adapter says. */
  readonly stopsOneJob: (by: string) => boolean
  /**
   * Asks the harness serving the conversation's run to move `calls`, its own, to the background; `undefined` for a
   * conversation whose run no harness serves, whose calls are the engine's.
   */
  readonly moveHosted: (conversation: ConversationId, calls: ReadonlyArray<string>) => Effect.Effect<Moved> | undefined
}

export class KernelHarness extends Context.Service<KernelHarness, KernelHarnessService>()("sigma/KernelHarness") {
  static readonly layer = (
    home: Home,
    readOnly: boolean,
    live: ClaudeLiveOptions,
    connector: ReadonlyArray<string> | undefined,
    bashTimeout?: number,
  ) =>
    Layer.effect(
      KernelHarness,
      Effect.gen(function* () {
        const { instances, agents, claude, agy, agentTypes, skills } = yield* Providers
        const lifetime = yield* Lifetime
        // An idle conversation compacts as a person's compact does, by its `/compact` input; one that is busy again by
        // then refuses it and goes on.
        let compactIdle = (_conversation: ConversationId): Effect.Effect<void, unknown> => Effect.void
        let recordReports = (
          _conversation: ConversationId,
          _reports: ReadonlyArray<JobReport>,
        ): Effect.Effect<void, unknown> => Effect.void
        let wakeHosted = (
          _conversation: ConversationId,
          _reports: ReadonlyArray<JobReport>,
        ): Effect.Effect<void, unknown> => Effect.void
        let tellJobs = (_conversation: ConversationId): Effect.Effect<JobsTeller, unknown> =>
          Effect.succeed(() => Effect.void)
        // Opened before the harness, so a server stop closes the live Claude Code processes after the runs (D3).
        const processes = yield* makeHostedProcesses({
          ...(live.idle === undefined ? {} : { idle: live.idle }),
          ...(live.clock === undefined ? {} : { clock: live.clock }),
          ...(live.idleCompaction ? { compact: (conversation) => compactIdle(conversation) } : {}),
          ...(live.stop === undefined ? {} : { stop: live.stop }),
          hold: lifetime.hold,
          wake: (conversation, reports) => wakeHosted(conversation, reports),
          record: (conversation, reports) => recordReports(conversation, reports),
        })
        const stoppedTooOften = new Map<ConversationId, number>()
        const registry = createRegistry()
        const mcpServers = makeMcpServers()
        // Closed after the harness, which stops the scripts first. Closing asks a stuck worker to stop and does not wait
        // for it (F19).
        const sandbox = yield* Effect.acquireRelease(
          Effect.sync(() => new CodemodeSandbox()),
          (sandbox) => Effect.promise(() => sandbox.close()),
        )
        // One processor prepares the images `read` returns and the images people attach, in a worker that exits when idle.
        const images = createNodePhotonImages()
        const models = fromProviders(
          [...instances.values()].flatMap((instance) => (instance.provider ? [instance.provider] : [])),
        )
        // A crash leaves the local commands it ran running. They are killed before any run resumes, which would start them
        // again beside the old copies (D15). The home's lock is held, so none of them is another server's.
        const commands = new ProcessRegistry(home.processes)
        if (!readOnly) commands.sweep()
        // A killed server leaves its agy processes' bridge sockets; none of them is another server's either (D14).
        if (!readOnly) clearBridges(home.bridges)
        // Closed after the harness, so the runs stop before their targets' channels end; ending a channel stops the
        // target's commands (D7).
        const targets = yield* Effect.acquireRelease(
          // A read-only server changes nothing, and a hello on a target sweeps what an earlier server left running there.
          Effect.sync(() => openTargets(home, readOnly ? undefined : connector)),
          (targets) => targets.close(),
        )
        const local = (cwd: string) => new LocalExecutionEnv({ cwd, processes: commands })
        const homeEnv = local(home.dir)
        const envOf = (agent: { readonly cwd?: string; readonly target?: string }) => envOn(targets, local, home, agent)
        const workspaceOf = (
          agent: { readonly cwd?: string; readonly target?: string },
          env: ExecutionEnv,
          conversation?: ConversationId,
        ): Workspace => {
          const target = agent.target
          const reaching = conversation === undefined ? undefined : reachingIn(() => harness, conversation)
          return {
            env,
            cwd: agent.cwd ?? home.dir,
            home: { dir: home.dir, env: homeEnv },
            local: isLocal(target),
            reachable: isLocal(target) ? Effect.void : Effect.asVoid(targets.connect(target, reaching)),
          }
        }
        const typesOf: AgentTypes = (agent, env) =>
          env === undefined ? Effect.succeed([]) : agentTypes(agent.model?.provider, workspaceOf(agent, env))
        const adapters = [
          claudeAdapter((provider) => claude.get(provider)),
          agyAdapter((provider) => agy.get(provider), { dir: home.bridges, command: bridgeCommand }),
        ]
        // A harness that cuts a call of sigma's tools sooner than a wait returns, as agy does, limits each wait (D15).
        const waitLimit = (provider: string) =>
          adapters.find((adapter) => adapter.settings(provider) !== undefined)?.ownToolLimit
        const workers = agentTools(agents, typesOf, instances, {
          waitLimit,
          ...(live.clock === undefined ? {} : { clock: live.clock }),
        })
        const base = [
          sigmaTools(() => harness, images, bashTimeout),
          workers,
          codeModeTools(sandbox),
          mcpTools(mcpServers, () => harness),
        ]
        for (const extension of base) registry.install(extension)
        registry.install(
          workspaceInstructions(
            instances,
            (agent, env, conversation) => (env === undefined ? undefined : workspaceOf(agent, env, conversation)),
            typesOf,
            skills,
          ),
        )
        registry.install(
          targetSection(
            targets,
            () => harness,
            (provider) => claude.has(provider),
          ),
        )
        // A local conversation's harness, Claude Code or agy, has its own tools and subagents, and is offered sigma's
        // worker tools beside them (D17), agy's over the bridge (D14). A remote one's Claude Code runs with remote hands,
        // with only sigma's (D9); agy runs only locally.
        const hosted = hostedRunTasks({
          adapters,
          offered: offeredToHarness,
          title: (conversation) => titleOf(harness, conversation),
          rootConversation: (conversation) => rootName(harness, conversation),
          processes,
          mcp: (agent, root) => mcpServers.offers(agent.mcpServers ?? [], root),
          elsewhere: [MCP_EXTENSION],
          remoteHands: {
            cwd: (target) => targetLoop(home, target),
            notice: targetNotice(targets, () => harness),
            retell: (entry) =>
              retellTarget(entry) ??
              (entry.kind === INTERRUPTED_KIND
                ? `${(entry.data as { author: Author }).author.name} interrupted the run`
                : undefined),
          },
        })
        registry.install({ name: "hosted", tasks: hosted.tasks })
        // A run ended for the limit was aborted; its run_end says why.
        const runEnded = (tx: Tx, run: EndedRun) => {
          // The first run to end after the abort is the one the limit stopped, however it ended.
          const stops = stoppedTooOften.get(run.conversationId)
          stoppedTooOften.delete(run.conversationId)
          if (stops === undefined || run.answered || run.end.status === "done") return writeRunEnd(tx, run)
          return endRun(tx, run.conversationId, { outcome: "restart_limit", message: restartLimitMessage(stops) })
        }
        const harness: Harness = yield* Effect.acquireRelease(
          Effect.flatMap(openSqliteStorage(home.database), (storage) =>
            openHarness(storage, {
              registry,
              models,
              // A run's tool calls tell its clients while they wait for the target's hello.
              env: (agent) =>
                Effect.succeed(
                  envOn(
                    targets,
                    local,
                    home,
                    agent,
                    reachingIn(() => harness, agent.conversationId),
                  ),
                ),
              runEnded,
              inputWithdrawn,
              runTasks: hosted.runTasks,
              jobEnded: (conversation) =>
                Effect.map(tellJobs(conversation), (tell) => (tx, report, requestId) => tell(tx, [report], requestId)),
              // The agents document is in the view for the timeline, which lists each worker with an assignment in flight as a job.
              viewDocs: [ReachingDoc, AgentsDoc],
              // A prompt queued behind a run that fails runs next, as one queued behind an answer does.
              settings: { afterFailedRun: "continue" },
              readOnly,
            }),
          ),
          (harness) => Effect.ignore(harness.close),
        )
        compactIdle = (conversation) =>
          Effect.flatMap(harness.conversation(conversation), (handle) => {
            if (handle === undefined) return Effect.fail(new Error(`conversation ${conversation} is gone`))
            return compactInRun(handle, { author: SIGMA, whenBusy: "reject" })
          })
        // Every job's end reaches its conversation one way (D4): its reports as input, which an idle conversation runs
        // and a busy one places at its next step, in the commit the caller gives. A worker's goes through a reporter in
        // its parent, which mails the wake run's answer (D8 of s-7bmc8w). A job sigma ran is told under its request id,
        // in the commit that ends it; a harness that woke by itself has its reports told in a commit of their own (D3).
        tellJobs = (conversation) =>
          Effect.gen(function* () {
            const worker: JobsTeller | undefined = yield* wakeWorker(harness, conversation)
            if (worker !== undefined) return worker
            const handle = yield* harness.conversation(conversation)
            const tell: JobsTeller = (tx, reports, requestId) =>
              handle === undefined
                ? Effect.void
                : Effect.forEach(reports, (report) => handle.submit(tx, reportInput(report, requestId)), {
                    discard: true,
                  })
            return tell
          })
        // No requestId: the harness's task id names a resumed subagent's every end, and nothing retries a wake.
        wakeHosted = (conversation, reports) =>
          Effect.gen(function* () {
            const tell = yield* tellJobs(conversation)
            const handle = yield* harness.conversation(conversation)
            if (handle !== undefined) yield* handle.commit((tx) => tell(tx, reports))
          })
        // A process closed holding reports no run took: they join the transcript without a run, and a new process is
        // told them as anything else its session missed.
        recordReports = (conversation, reports) =>
          Effect.flatMap(harness.conversation(conversation), (handle) =>
            handle === undefined
              ? Effect.void
              : handle.commit((tx) =>
                  Effect.forEach(reports, (report) => appendReport(tx, conversation, report, Date.now()), {
                    discard: true,
                  }),
                ),
          )
        // Read-only, nothing runs, so no run counts a stop.
        if (!readOnly) for (const [id, stops] of yield* countStops(harness)) stoppedTooOften.set(id, stops)
        if (!readOnly) yield* forgetReaching(harness)
        const status = yield* followTreeStatus(harness)
        return {
          home,
          harness,
          stoppedTooOften,
          status,
          images,
          models,
          readOnly,
          targets,
          envOf,
          workspaceOf,
          mcpServers,
          // Sigma stops each command it started alone; a harness, as its adapter says.
          stopsOneJob: (by: string) =>
            by === SIGMA_JOBS || adapters.find((adapter) => adapter.name === by)?.stopsOneJob === true,
          moveHosted: processes.background,
        }
      }).pipe(Effect.orDie),
    )
}

/** Sigma as the author of what it does on its own, such as compacting an idle conversation. */
const SIGMA: Author = { id: "sigma", name: "sigma" }

/**
 * Compacts a conversation whose provider runs its own loop, such as Claude Code: its `/compact` input starts a run in
 * which the provider summarizes its context, committed as a compaction entry. `whenBusy` defaults to queueing.
 */
const compactInRun = (
  conversation: Conversation,
  request: { readonly author: Author; readonly instructions?: string; readonly whenBusy?: "reject" },
) => {
  const requestId = crypto.randomUUID()
  const text = request.instructions === undefined ? "/compact" : `/compact ${request.instructions}`
  return conversation.submit({
    type: "input",
    content: [{ type: "text", text }],
    requestId,
    entry: { kind: INPUT_KIND, data: { author: request.author, requestId } },
    ...(request.whenBusy === undefined ? {} : { whenBusy: request.whenBusy }),
  })
}

/** How the run of a `/compact` input ended, as `conversation/compact` answers. */
const compactionOfRun = (conversation: Conversation, submission: Submission) =>
  Effect.gen(function* () {
    const settled = yield* submission.wait
    if (settled.type !== "input") return yield* Effect.die(new Error(`a /compact input settled as a ${settled.type}`))
    if (settled.status === "unanswered") {
      // Withdrawn while queued, or its run stopped.
      if (settled.reason === "aborted") return { outcome: "stopped" as const }
      const message = typeof settled.detail === "string" ? settled.detail : settled.reason
      return { outcome: "failed" as const, message }
    }
    // The run's entries run from its input to its answer; the provider's summary is among them when it compacted.
    const span = Number(settled.answer) - Number(settled.entry) + 1
    const entries = yield* conversation.entries(
      { minEntryId: settled.entry, maxEntryId: settled.answer, order: "ascending" },
      span,
    )
    return entries.items.some((entry) => entry.kind === COMPACTION_KIND)
      ? { outcome: "compacted" as const }
      : { outcome: "nothing_to_compact" as const }
  })

/** The rows a page of timeline/rows holds when its caller names no limit: a default, which a caller overrides. */
const TIMELINE_ROWS = 40
/** The entries timeline/rows reads from the store in one call, as the view's own scan does. */
const TIMELINE_PAGE = 256

const toWindow = (window: Window | undefined): ConversationWindow | undefined =>
  window === undefined
    ? undefined
    : {
        ...(window.from === undefined ? {} : { from: idFromNumber<EntryId>(window.from) }),
        ...(window.min === undefined ? {} : { min: window.min }),
        ...(window.max === undefined ? {} : { max: window.max }),
      }

const Handlers = SigmaRpcs.toLayer(
  Effect.gen(function* () {
    const {
      home,
      harness,
      stoppedTooOften,
      status,
      images,
      models,
      readOnly,
      targets,
      envOf,
      workspaceOf,
      mcpServers,
      stopsOneJob,
      moveHosted,
    } = yield* KernelHarness
    const connectionQueue = yield* ConnectionQueue
    const connections = yield* Connections
    const providers = yield* Providers
    const setup = yield* Setup.make(
      providers.instances,
      yield* committedSignIns(harness, readOnly),
      yield* committedInstalls(harness, readOnly),
      (yield* Lifetime).hold,
    )
    const lifetime = yield* Lifetime
    // Keeps the server up while the harness has work, such as a run a submission started or a crash left.
    const scope = yield* Effect.scope
    // The hold is taken before `admit` and handed to an idle wait that starts after it, so the work `admit` admits
    // is never unheld: an idle wait started earlier can return before the work exists.
    // The hold waits for every live task, background ones too, such as a worker and its reporter, but not for work that
    // waits for a person: such work stays committed, and the next server asks again, as it does after a crash. Nor for
    // a blocked task, which no definition here can run. A Claude Code job lives as long as its process, whose own hold
    // keeps the server up, and which a stop closes, cutting the job off (D5).
    /**
     * What waits for a person: the live tasks that do, by ID, and whether a harness's run was left out of them only
     * because one of its own calls runs, so that a change to its conversation's live calls can change the answer. A
     * call whose approval is unanswered waits for a person, and so does every task above it, its owner or the task that
     * owns its conversation, such as a worker's anchor. A harness's run, such as Claude Code's, runs its calls in its
     * own process, so it waits only while none of its calls runs without an unanswered approval or a foreground
     * subagent that waits for one. A reporter waits when the run of the conversation it submits to does.
     */
    const waitingForPerson = (tasks: ReadonlyArray<TaskRecord>) =>
      Effect.gen(function* () {
        const live = new Map(tasks.map((task) => [String(task.id), task]))
        const asking = new Set<string>()
        for (const conversationId of new Set(tasks.map((task) => task.conversationId))) {
          const approvals = yield* harness.session.snapshot(ApprovalsDoc, conversationId)
          for (const [key, request] of Object.entries(approvals?.requests ?? {}))
            if (request.answer === undefined) asking.add(key)
        }
        // The calls that started a subagent which waits for a person, by `<conversation>/<call>`.
        const throughSubagent = new Set<string>()
        let spared = false
        const runsOwnCall = (task: TaskRecord) =>
          Effect.map(harness.session.snapshot(LiveDoc, task.conversationId), (doc) => {
            if (String(doc?.run?.taskId) !== String(task.id)) return false
            const runs = (doc?.tools ?? []).some(
              (slot) =>
                slot.status === "running" &&
                slot.taskId === undefined &&
                !asking.has(`${task.id}/${slot.callId}`) &&
                !throughSubagent.has(`${task.conversationId}/${slot.callId}`),
            )
            spared ||= runs
            return runs
          })
        const waiting = new Set<string>()
        const climbs = [...asking].flatMap((key) => approvalTask(key) ?? [])
        while (climbs.length > 0) {
          for (let at: TaskId | undefined = climbs.shift(); at !== undefined; ) {
            const task = live.get(String(at))
            if (task === undefined || waiting.has(String(at)) || (yield* runsOwnCall(task))) break
            waiting.add(String(at))
            const owner =
              task.owner ??
              (yield* harness.session.read((storage) => storage.conversation(task.conversationId)))?.owner?.taskId
            // A subagent's job waits in the call of its parent that started it: unless that call already answered, as
            // a background subagent's does, the parent's run waits on the job.
            const parent = task.kind === JOB_KIND && owner !== undefined ? live.get(String(owner)) : undefined
            if (parent !== undefined) {
              const call = String((task.input as { call: string }).call)
              throughSubagent.add(`${parent.conversationId}/${call}`)
              const doc = yield* harness.session.snapshot(LiveDoc, parent.conversationId)
              const run = doc?.run?.taskId
              if (run !== undefined && doc?.tools?.some((slot) => slot.callId === call && slot.status === "running"))
                climbs.push(run)
            }
            at = owner
          }
        }
        // A run is the conversation's work outside its background tasks, such as its reporters.
        const runWaits = (conversationId: ConversationId) =>
          tasks.some(
            (task) => task.conversationId === conversationId && !task.background && waiting.has(String(task.id)),
          )
        for (const task of tasks) {
          const awaited = reporterAwaits(task)
          if (awaited !== undefined && runWaits(awaited)) waiting.add(String(task.id))
        }
        return { waiting, spared }
      })
    // Count the commits that can change what waits for a person while the hold waits: a conversation's approvals, as a
    // call asks or is answered, and its live calls, as a call a harness's run runs beside one that asks ends.
    const approvalsChanged = yield* SubscriptionRef.make(0)
    const callsChanged = yield* SubscriptionRef.make(0)
    const changesObserver = harness.session.observeCommits({
      advance: (publication) => {
        const changed = (kind: string) =>
          publication.changes.some((change) => change.type === "document" && change.record.kind === kind)
        if (changed(ApprovalsDoc.definition.kind))
          Effect.runSync(SubscriptionRef.update(approvalsChanged, (count) => count + 1))
        if (changed(LiveDoc.definition.kind)) Effect.runSync(SubscriptionRef.update(callsChanged, (count) => count + 1))
      },
      end: () => {},
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => changesObserver.detach()))
    // Ephemeral runs in flight: they are no task, so a stop waits for them by this count.
    const ephemerals = yield* SubscriptionRef.make(0)
    // Settled: nothing runs that a stop waits for. Idle also waits for the commands sigma runs in the background, which
    // a stop cuts off; a harness's jobs keep the server up through its process instead.
    const quietFor = (stop: "stop" | "idle") =>
      Effect.gen(function* () {
        const changes = (ref: SubscriptionRef.SubscriptionRef<number>, seen: number) =>
          SubscriptionRef.changes(ref).pipe(
            Stream.takeUntil((count) => count !== seen),
            Stream.runDrain,
          )
        for (;;) {
          yield* SubscriptionRef.changes(ephemerals).pipe(
            Stream.takeUntil((count) => count === 0),
            Stream.runDrain,
          )
          const approvals = yield* SubscriptionRef.get(approvalsChanged)
          const calls = yield* SubscriptionRef.get(callsChanged)
          const { tasks } = yield* harness.inspect
          const person = yield* waitingForPerson(tasks.map((task) => task.record))
          const live = tasks.filter(
            (task) =>
              task.state.kind !== "blocked" &&
              !JOB_KINDS.has(task.record.kind) &&
              (stop === "idle" || task.record.kind !== COMMAND_KIND) &&
              !person.waiting.has(String(task.record.id)),
          )
          // What was read is still so: nothing it was read from changed since.
          const unchanged =
            (yield* SubscriptionRef.get(approvalsChanged)) === approvals &&
            (!person.spared || (yield* SubscriptionRef.get(callsChanged)) === calls)
          if (live.length === 0 && unchanged) return
          // Until they settle, or what they were read from changes: then what waits for a person is read again.
          yield* Effect.raceAll([
            Effect.forEach(live, (task) => harness.waitForTask(task.record.id), {
              concurrency: "unbounded",
              discard: true,
            }),
            changes(approvalsChanged, approvals),
            ...(person.spared ? [changes(callsChanged, calls)] : []),
          ])
        }
      })
    const heldUntilIdle = <A, E>(admit: Effect.Effect<A, E>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const held = yield* Scope.make()
          yield* Scope.provide(lifetime.hold, held)
          const admitted = yield* Effect.exit(restore(admit))
          yield* Effect.forkIn(Effect.ensuring(Effect.ignore(quietFor("idle")), Scope.close(held, Exit.void)), scope)
          return yield* admitted
        }),
      )
    /** Refuses a call that would change the home when the server opened it read-only. */
    const writable = readOnly
      ? Effect.fail(
          new ReadOnlyServer({
            message: `the server opened ${home.dir} read-only, so it changes nothing; stop it and run sigma serve to make changes`,
          }),
        )
      : Effect.void
    const writing =
      <P, A, E, R>(handler: (payload: P) => Effect.Effect<A, E, R>) =>
      (payload: P) =>
        Effect.andThen(writable, handler(payload))
    if (!readOnly) yield* heldUntilIdle(Effect.orDie(harness.resume))
    // Ends each run the server stopped during too often; its run_end says restart_limit.
    for (const id of stoppedTooOften.keys()) {
      yield* heldUntilIdle(
        Effect.orDie(Effect.flatMap(harness.conversation(id), (conversation) => conversation?.abort() ?? Effect.void)),
      )
    }

    /** The kernel number of a wire id: a chosen id's mapping, or the number it is. */
    const resolve = (id: string) =>
      Effect.map(Effect.orDie(harness.session.snapshot(ConversationIdsDoc)), (chosen) => {
        const mapped = chosenNumber(chosen, id)
        return mapped === undefined ? kernelNumber(id) : idFromNumber<ConversationId>(mapped)
      })

    const find = (id: string) =>
      Effect.flatMap(
        Effect.flatMap(resolve(id), (kernelId) =>
          kernelId === undefined ? Effect.succeed(undefined) : Effect.orDie(harness.conversation(kernelId)),
        ),
        (conversation) =>
          conversation === undefined
            ? Effect.fail(new NoSuchConversation({ conversation: id }))
            : Effect.succeed(conversation),
      )

    const agentOf = (conversation: Conversation) => Effect.orDie(conversation.agent)

    /** A conversation that takes input: not one its parent's provider runs inside its parent's run. */
    const takingInput = (id: string) =>
      Effect.gen(function* () {
        const conversation = yield* find(id)
        const lineage = yield* lineageOf(harness, conversation.id)
        if (lineage !== undefined && lineage.task === undefined) return yield* new TakesNoInput({ conversation: id })
        return conversation
      })

    /**
     * The skills `text` names, read now. A skill named while its target is unreachable could not be read, and the
     * input would go without it, as if it named none: it is refused instead, so the person knows.
     */
    const skillsNamed = (agent: Agent, text: string) =>
      Effect.gen(function* () {
        const env = envOf(agent)
        if (skillNames(text).length > 0 && toldOfWorkspace(providers.instances, agent)) yield* reach(agent.target)
        return yield* attachedSkills(env, text, providers.skills(agent.model?.provider, workspaceOf(agent, env)))
      })

    // Starts with a chosen id one at a time, so two starts with one new id make one conversation.
    const choosing = yield* Semaphore.make(1)

    // A remote target is reached before a start: one that cannot be reached starts nothing (D4).
    const reach = (target: string | undefined) =>
      isLocal(target)
        ? Effect.succeed(undefined)
        : targets.connect(target).pipe(
            Effect.map((hello) => ({ target, hello })),
            Effect.mapError((error) => new TargetUnavailable({ target, reason: error.reason })),
          )
    const startConversation = (
      cwd: string,
      reached: { readonly target: string; readonly hello: AgentHello } | undefined,
      id: string | undefined,
      approvals: "ask" | "auto" | undefined,
      instructions: string | undefined,
      servers: ReadonlyArray<McpServerRef> | undefined,
      /** What `servers` listed, for a start whose id the client chose; one it did not lists once it is created. */
      listed: McpListed | undefined,
      ask: ModelAsk,
      author: Author,
    ) =>
      Effect.gen(function* () {
        yield* writable
        const remote = reached?.target
        const last = yield* Effect.orDie(harness.session.snapshot(LastModelDoc))
        const project = yield* projectDefaultModel(
          envOf({ cwd, ...(remote === undefined ? {} : { target: remote }) }),
          cwd,
        )
        const { selection, instance } = yield* providers.choose(project, ask, last?.selection)
        const model = yield* agentModel(selection, instance)
        // One commit: a second start with the same id finds the first one's mapping.
        let started: ConversationId | undefined
        const conversation = yield* Effect.orDie(
          harness.createConversation({
            ownership: { kind: "ownerless" },
            agent: { ...model, cwd, ...(instructions === undefined ? {} : { instructions }) },
            ...(remote === undefined ? {} : { target: remote }),
            init: (tx, created) =>
              Effect.gen(function* () {
                started = created
                if (reached !== undefined) yield* recordTarget(tx, created, reached.target, reached.hello)
                if (approvals === "auto") yield* approveAutomatically(tx, created)
                if (id !== undefined) (yield* tx.doc(ConversationIdsDoc)).ids[id] = Number(created)
                ;(yield* tx.doc(LastModelDoc)).selection = { ...selection }
                yield* tx.appendEntry(created, { kind: STARTED_KIND, data: { author } })
                if (listed !== undefined) yield* recordMcpServers(tx, created, listed)
              }),
          }),
        )
        const name = id ?? String(started ?? conversation.id)
        // Its number names it only once it exists. No client knows it before this call answers.
        if (listed === undefined && servers !== undefined && servers.length > 0) {
          const late = yield* mcpServers.list(servers, name)
          yield* Effect.orDie(conversation.commit((tx) => recordMcpServers(tx, conversation.id, late)))
        }
        return { conversation: name, model: selectionOf(model) }
      })

    /**
     * Gives a new conversation the MCP servers it starts with, as they listed, before anyone can send it input: their
     * tools are fixed from its first request (D22 of the attn plot s-ct56cj). A server that did not list offers it
     * none, and an entry tells its clients why.
     */
    const recordMcpServers = (tx: Tx, conversation: ConversationId, listed: McpListed) =>
      Effect.gen(function* () {
        ;(yield* tx.doc(AgentDoc, conversation)).mcpServers = structuredClone([...listed.servers])
        for (const { server, reason } of listed.unlisted)
          yield* tx.appendEntry(conversation, { kind: MCP_UNLISTED_KIND, data: { server, reason } })
      })

    /**
     * A watch's items: `first` of the value `attach` observes, then each commit's operations on it. A full queue ends
     * the watch instead of holding the Session line; what it held is dropped so the client hears FellBehind at its next
     * read.
     */
    const follow = <V, I, E>(
      attach: (observer: DocumentObserver<V>) => Effect.Effect<DocumentObservation<V>, E>,
      first: (value: V) => I,
    ) =>
      Effect.gen(function* () {
        const queue = yield* Queue.bounded<
          I | { readonly _tag: "change"; readonly ops: ReadonlyArray<unknown> },
          FellBehind | Cause.Done
        >(connectionQueue)
        let behind = false
        const observation = yield* Effect.acquireRelease(
          attach({
            // On the Session line: only capture.
            advance: (change) => {
              if (behind || Queue.offerUnsafe(queue, { _tag: "change" as const, ops: change.ops })) return
              behind = true
              Effect.runSync(Queue.clear(queue))
              Queue.failCauseUnsafe(queue, Cause.fail(new FellBehind({ limit: connectionQueue })))
            },
            end: (end) => {
              if (end.kind === "ended") Queue.endUnsafe(queue)
              else Queue.failCauseUnsafe(queue, Cause.die(end.error))
            },
          }),
          (attached) => Effect.sync(() => attached.detach()),
        )
        return Stream.concat(Stream.make(first(observation.value)), Stream.fromQueue(queue))
      })

    /** Refuses an id a client chose that cannot name a new conversation, or names one already. */
    const freshChoice = (id: string) =>
      Effect.gen(function* () {
        const refused = refusedChoice(id)
        if (refused !== undefined) return yield* new InvalidConversationId({ message: refused })
        // refusedChoice refuses every all-digit id, so only a chosen id can be taken.
        if (chosenNumber(yield* Effect.orDie(harness.session.snapshot(ConversationIdsDoc)), id) !== undefined)
          return yield* new InvalidConversationId({ message: `${id} already names a conversation` })
      })

    const fork = (id: string, at: number, chosen: string | undefined, author: Author) =>
      Effect.gen(function* () {
        const conversation = yield* takingInput(id)
        const entry = idFromNumber<EntryId>(at)
        const visible = yield* Effect.orDie(harness.session.read((storage) => storage.entry(conversation.id, entry)))
        if (visible === undefined) return yield* new NoSuchEntry({ entry: at })
        const auto = (yield* Effect.orDie(harness.session.snapshot(ApprovalsDoc, conversation.id)))?.auto === true
        // The fork goes on with the settings as they are now, not as they were at `at`.
        const settings = yield* Effect.orDie(harness.session.snapshot(AgentDoc, conversation.id))
        const forked = yield* Effect.orDie(
          conversation.fork(entry, {
            ownership: { kind: "ownerless" },
            init: (tx, created) =>
              Effect.gen(function* () {
                if (settings !== undefined) {
                  const agent = yield* tx.doc(AgentDoc, created)
                  for (const key of Object.keys(agent)) delete agent[key as keyof typeof agent]
                  Object.assign(agent, structuredClone(settings))
                }
                if (auto) yield* approveAutomatically(tx, created)
                if (chosen !== undefined) (yield* tx.doc(ConversationIdsDoc)).ids[chosen] = Number(created)
                yield* tx.appendEntry(created, { kind: FORKED_KIND, data: { author } })
              }),
          }),
        )
        return { conversation: chosen ?? String(forked.id) }
      })

    const watchTasks = Stream.unwrap(
      Effect.gen(function* () {
        yield* lifetime.hold
        return yield* follow(
          (observer) => Effect.orDie(harness.observeTaskGraph(observer)),
          (graph): TaskGraphItem => ({ _tag: "graph", graph: graph as unknown as { tasks: Record<string, unknown> } }),
        )
      }),
    )

    const watch = (id: string, window: Window | undefined) =>
      Stream.unwrap(
        Effect.gen(function* () {
          yield* lifetime.hold
          const conversation = yield* find(id)
          return yield* follow(
            (observer) =>
              harness.observeConversation(conversation.id, observer, toWindow(window)).pipe(
                Effect.orDie,
                // The harness checks the window's bounds and names the one that is wrong.
                Effect.catchDefect((defect) =>
                  defect instanceof RangeError
                    ? Effect.fail(new InvalidWindow({ message: defect.message }))
                    : Effect.die(defect),
                ),
              ),
            (view: ConversationView): ViewItem => ({ _tag: "view", view: toView(view) }),
          )
        }),
      )

    const sourceOf = (id: string, view: ConversationView): Source => ({
      conversation: id,
      entries: view.entries as unknown as ReadonlyArray<SourceEntry>,
      ...(view.before === undefined ? {} : { before: Number(view.before) }),
      docs: view.docs,
    })

    /**
     * A conversation's timeline, then what each commit changed of it. The Session line only hands over the newest view;
     * the rows are made off it and compared with the ones the client holds, so a client that reads slowly skips commits
     * and gets fewer, larger changes: it is never dropped, and never holds the line.
     */
    const watchTimeline = (id: string, window: Window | undefined) =>
      Stream.unwrap(
        Effect.gen(function* () {
          yield* lifetime.hold
          const conversation = yield* find(id)
          const views = yield* Queue.sliding<ConversationView, Cause.Done>(1)
          const observation = yield* Effect.acquireRelease(
            harness
              .observeConversation(
                conversation.id,
                {
                  // On the Session line: only capture.
                  advance: (change) => {
                    Queue.offerUnsafe(views, change.value)
                  },
                  end: (end) => {
                    if (end.kind === "ended") Queue.endUnsafe(views)
                    else Queue.failCauseUnsafe(views, Cause.die(end.error))
                  },
                },
                toWindow(window),
              )
              .pipe(
                Effect.orDie,
                Effect.catchDefect((defect) =>
                  defect instanceof RangeError
                    ? Effect.fail(new InvalidWindow({ message: defect.message }))
                    : Effect.die(defect),
                ),
              ),
            (attached) => Effect.sync(() => attached.detach()),
          )
          let held = projectTimeline(sourceOf(id, observation.value))
          const first: TimelineItem = { _tag: "timeline", timeline: held }
          return Stream.concat(
            Stream.make(first),
            Stream.fromQueue(views).pipe(
              Stream.map((view): ReadonlyArray<TimelineItem> => {
                const next = projectTimeline(sourceOf(id, view))
                const ops = diffTimeline(held, next)
                held = next
                return ops.length === 0 ? [] : [{ _tag: "change", ops }]
              }),
              Stream.flattenIterable,
            ),
          )
        }),
      )

    /**
     * The rows of committed entries: of the range from..to, or else read back from to, run by run, until limit rows are
     * held. A page ends where a run begins. Where to cuts a run, its calls are joined with the results past to, and its
     * work folds when a run's end lies past to.
     */
    const timelineRows = (
      id: string,
      range: { readonly from: number | undefined; readonly to: number | undefined },
      limit: number,
      work: string | undefined,
    ) =>
      Effect.gen(function* () {
        const conversation = yield* find(id)
        const agent = yield* Effect.orDie(harness.session.snapshot(AgentDoc, conversation.id))
        const jobs = yield* Effect.orDie(harness.session.snapshot(JobsDoc, conversation.id))
        const docs = {
          ...(agent === undefined ? {} : { agent: agent }),
          ...(jobs === undefined ? {} : { [JOBS_KIND]: jobs }),
        }
        const newest = range.to === undefined ? {} : { maxEntryId: idFromNumber<EntryId>(range.to) }
        const page = (query: Parameters<typeof conversation.entries>[0], cursor: Cursor | undefined) =>
          Effect.map(Effect.orDie(conversation.entries(query, TIMELINE_PAGE, cursor)), (read) => ({
            entries: read.items as unknown as ReadonlyArray<SourceEntry>,
            next: read.next,
          }))
        /** The rows of entries that end at to, where the transcript may go on with the same run. */
        const cutRows = (entries: ReadonlyArray<SourceEntry>, to: number, options: ProjectOptions) =>
          Effect.gen(function* () {
            const open = openCalls(entries)
            const later: SourceEntry[] = []
            let cursor: Cursor | undefined
            reading: while (open.size > 0) {
              const read = yield* page({ minEntryId: idFromNumber<EntryId>(to + 1), order: "ascending" }, cursor)
              for (const entry of read.entries) {
                if (entry.kind === RUN_END_KIND) break reading
                const call = joinedCall(entry)
                if (call === undefined || !open.has(call)) continue
                later.push(entry)
                if (entry.kind === "tool_result") open.delete(call)
              }
              cursor = read.next
              if (cursor === undefined) break
            }
            const ended = (yield* Effect.orDie(harness.session.snapshot(LastRunEndDoc, conversation.id)))?.end
            const over = ended !== undefined && Number(ended.id) > to
            return projectRows({ conversation: id, entries, later, docs }, { over, ...options })
          })
        const rowsOf = (entries: ReadonlyArray<SourceEntry>, cut: boolean, options: ProjectOptions = {}) =>
          cut && range.to !== undefined
            ? cutRows(entries, range.to, options)
            : Effect.succeed(projectRows({ conversation: id, entries, docs }, options))
        if (range.from !== undefined) {
          const entries: SourceEntry[] = []
          let cursor: Cursor | undefined
          do {
            const read = yield* page(
              { minEntryId: idFromNumber<EntryId>(range.from), ...newest, order: "ascending" },
              cursor,
            )
            entries.push(...read.entries)
            cursor = read.next
          } while (cursor !== undefined)
          return { rows: yield* rowsOf(entries, true, work === undefined ? {} : { work }) }
        }
        let rows: TimelineRow[] = []
        let run: SourceEntry[] = []
        let cut = true
        let cursor: Cursor | undefined
        do {
          const read = yield* page({ ...newest, order: "descending" }, cursor)
          for (const entry of read.entries) {
            if (entry.kind === RUN_END_KIND && run.length > 0) {
              rows = [...(yield* rowsOf(run.reverse(), cut)), ...rows]
              run = []
              cut = false
              if (rows.length >= limit) return { rows, before: entry.id }
            }
            run.push(entry)
          }
          cursor = read.next
        } while (cursor !== undefined)
        return { rows: [...(yield* rowsOf(run.reverse(), cut)), ...rows] }
      })

    return SigmaRpcs.of({
      initialize: () => Effect.succeed({ version: VERSION, protocol: PROTOCOL_VERSION, readOnly, pid: process.pid }),
      "mcp/register": ({ name, url, headers }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            // A registration lasts while its stream does, which the connection's end ends; it holds the server.
            yield* lifetime.hold
            yield* mcpServers.register(name, url, headers ?? {})
            return Stream.concat(Stream.make({ name }), Stream.never)
          }),
        ),
      "conversation/start": ({ cwd, target, id, approvals, instructions, mcpServers: servers, author, ...ask }) =>
        Effect.gen(function* () {
          const own = servers?.find((server) => server.name === OWN_MCP_SERVER)
          if (own !== undefined)
            return yield* new InvalidMcpServer({ name: own.name, message: `${OWN_MCP_SERVER} names sigma's own tools` })
          const start = (
            id: string | undefined,
            reached: Parameters<typeof startConversation>[1],
            listed: McpListed | undefined,
          ) => startConversation(cwd, reached, id, approvals, instructions, servers, listed, ask, author)
          if (id === undefined) return yield* start(undefined, yield* reach(target), undefined)
          // A conversation's number opens it, as its chosen id does, and answers with the id every other call names it
          // by; a number that names none is refused below.
          const numbered = kernelNumber(id)
          if (numbered !== undefined && (yield* Effect.orDie(harness.conversation(numbered))) !== undefined) {
            return {
              conversation: yield* wireId(harness, numbered),
              model: selectionOf(yield* Effect.orDie(harness.resolveAgent(numbered))),
            }
          }
          const refused = refusedChoice(id)
          if (refused !== undefined) return yield* Effect.fail(new InvalidConversationId({ message: refused }))
          const chosen = Effect.gen(function* () {
            const existing = chosenNumber(yield* Effect.orDie(harness.session.snapshot(ConversationIdsDoc)), id)
            if (existing === undefined) return undefined
            const agent = yield* Effect.orDie(harness.resolveAgent(idFromNumber<ConversationId>(existing)))
            return { conversation: id, model: selectionOf(agent) }
          })
          // An id that names a conversation keeps it, whatever its target's state. A new one's target is reached, and
          // its MCP servers listed, outside the permit, so a target or a server slow to answer holds up no other start.
          const found = yield* chosen
          if (found !== undefined) return found
          const reached = yield* reach(target)
          const listed = servers === undefined || servers.length === 0 ? undefined : yield* mcpServers.list(servers, id)
          return yield* choosing.withPermits(1)(
            Effect.gen(function* () {
              return (yield* chosen) ?? (yield* start(id, reached, listed))
            }),
          )
        }),
      "conversation/submit": writing(({ conversation: id, requestId, author, text, images: attaching = [], steer }) =>
        Effect.gen(function* () {
          const conversation = yield* takingInput(id)
          const agent = yield* agentOf(conversation)
          const { content, attached } = userInput(
            text,
            yield* skillsNamed(agent, text),
            yield* attachedImages(attaching, images, models, agent),
          )
          const entry = {
            kind: INPUT_KIND,
            data: {
              author,
              requestId,
              ...(attached.length === 0 ? {} : { skills: attached }),
              ...(attaching.length === 0 ? {} : { images: attaching.map((image) => image.name) }),
            },
          }
          const submission = yield* heldUntilIdle(
            Effect.orDie(
              conversation.submit({
                type: "input",
                content,
                requestId,
                entry,
                ...(steer ? { whenBusy: "steer" as const } : {}),
              }),
            ),
          )
          return { submission: submission.id }
        }),
      ),
      "conversation/list": () => listConversations(harness),
      "conversation/select_model": writing(({ conversation: id, author, selection }) =>
        Effect.gen(function* () {
          const conversation = yield* takingInput(id)
          const instance = providers.instances.get(selection.provider)
          if (instance === undefined) return yield* new UnknownProvider({ provider: selection.provider })
          const model = yield* agentModel(selection, instance)
          const subagent = (yield* lineageOf(harness, conversation.id)) !== undefined
          yield* Effect.orDie(
            conversation.commit((tx) =>
              Effect.gen(function* () {
                yield* switchModel(tx, conversation.id, {
                  model: model.model,
                  thinkingLevel: model.thinkingLevel ?? null,
                })
                yield* tx.appendEntry(conversation.id, { kind: MODEL_CHANGED_KIND, data: { author, selection } })
                // The model chosen last is one a person chose for a conversation they started.
                if (!subagent) (yield* tx.doc(LastModelDoc)).selection = { ...selection }
              }),
            ),
          )
        }),
      ),
      "skills/list": ({ conversation: id }) =>
        Effect.gen(function* () {
          const agent = yield* agentOf(yield* find(id))
          return [...(yield* providers.skills(agent.model?.provider, workspaceOf(agent, envOf(agent))))]
        }),
      "conversation/entries": ({ conversation: id, from, to, order, limit, cursor }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          const page = yield* Effect.orDie(
            conversation.entries(
              {
                ...(from === undefined ? {} : { minEntryId: idFromNumber<EntryId>(from) }),
                ...(to === undefined ? {} : { maxEntryId: idFromNumber<EntryId>(to) }),
                ...(order === undefined ? {} : { order }),
              },
              limit,
              cursor as Cursor | undefined,
            ),
          )
          return {
            entries: page.items as unknown as ReadonlyArray<WireEntry>,
            ...(page.next === undefined ? {} : { next: page.next }),
          }
        }),
      "conversation/context": ({ conversation: id, at }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          const entry = at === undefined ? undefined : idFromNumber<EntryId>(at)
          if (entry !== undefined) {
            const visible = yield* Effect.orDie(
              harness.session.read((storage) => storage.entry(conversation.id, entry)),
            )
            if (visible === undefined) return yield* new NoSuchEntry({ entry: at! })
          }
          const context = yield* Effect.orDie(conversation.context(entry === undefined ? {} : { at: entry }))
          return { messages: context.messages, entries: context.entries.map((record) => Number(record.id)) }
        }),
      "conversation/watch": ({ conversation, window }) => watch(conversation, window),
      "timeline/watch": ({ conversation, window }) => watchTimeline(conversation, window),
      "timeline/rows": ({ conversation, from, to, limit, work }) =>
        timelineRows(conversation, { from, to }, limit ?? TIMELINE_ROWS, work),
      "conversation/fork": writing(({ conversation, at, id, author }) =>
        id === undefined
          ? fork(conversation, at, undefined, author)
          : choosing.withPermits(1)(Effect.andThen(freshChoice(id), fork(conversation, at, id, author))),
      ),
      "conversation/reset": writing(({ conversation: id, author, handoff }) =>
        Effect.flatMap(takingInput(id), (conversation) =>
          heldUntilIdle(Effect.orDie(conversation.reset(handoff, { author }))),
        ),
      ),
      "conversation/compact": writing(({ conversation: id, author, instructions }) =>
        Effect.gen(function* () {
          const conversation = yield* takingInput(id)
          if (harness.runTasks.choose((yield* agentOf(conversation)).model) !== undefined) {
            // A person's compact queues behind a run in flight, as the same text typed would.
            const submission = yield* heldUntilIdle(
              Effect.orDie(
                compactInRun(conversation, { author, ...(instructions === undefined ? {} : { instructions }) }),
              ),
            )
            return yield* Effect.orDie(compactionOfRun(conversation, submission))
          }
          const task = yield* heldUntilIdle(Effect.orDie(conversation.compact(instructions, { author })))
          const outcome = (yield* Effect.orDie(harness.waitForTask(task))).state.outcome
          if (outcome.status === "completed") {
            // The summary is placed as a write; a compaction that found nothing to summarize places none.
            const { entryId, submissionId } = outcome.result
            return { outcome: entryId === undefined && submissionId === undefined ? "nothing_to_compact" : "compacted" }
          }
          if (outcome.status === "aborted") return { outcome: "stopped" as const }
          return { outcome: "failed" as const, message: outcome.error?.message ?? outcome.reason ?? outcome.status }
        }),
      ),
      "conversation/continue": writing(({ conversation: id, author }) =>
        Effect.gen(function* () {
          const conversation = yield* takingInput(id)
          // A working run is the reason to refuse first: how the run before it ended says nothing about this one.
          if ((yield* Effect.orDie(harness.session.snapshot(LiveDoc, conversation.id)))?.run !== undefined)
            return yield* new ConversationBusy({ conversation: id })
          const last = (yield* Effect.orDie(harness.session.snapshot(LastRunEndDoc, conversation.id)))?.end?.data
          if (last === undefined)
            return yield* new NothingToContinue({ message: "no run has ended here yet; send a message to start one" })
          if (last.outcome === "answered")
            return yield* new NothingToContinue({ message: "the last run answered; send a message to go on" })
          // The continue and the entry naming who continued commit together, before the run's first entry.
          const submission = yield* heldUntilIdle(
            conversation
              .commit((tx) =>
                Effect.gen(function* () {
                  const submission = yield* conversation.submit(tx, { type: "continue" })
                  yield* tx.appendEntry(conversation.id, { kind: CONTINUED_KIND, data: { author } })
                  return submission
                }),
              )
              .pipe(
                Effect.catchIf(
                  (error) => error instanceof BusyConversation,
                  () => Effect.fail(new ConversationBusy({ conversation: id })),
                ),
                Effect.catchIf(
                  (error) => !(error instanceof ConversationBusy),
                  (error) => Effect.die(error),
                ),
              ),
          )
          return { submission: Number(submission) }
        }),
      ),
      "submission/withdraw": writing(({ conversation: id, submission, author }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          const result = yield* Effect.orDie(
            harness.abortSubmission(idFromNumber<SubmissionId>(submission), conversation.id, { author }),
          )
          if (result === "not_found") return yield* new NoSuchSubmission({ submission })
          return { result: result === "aborted" ? ("withdrawn" as const) : result }
        }),
      ),
      "submission/update": writing(({ conversation: id, submission, author, text, steer }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          const sid = idFromNumber<SubmissionId>(submission)
          const attached = text === undefined ? undefined : yield* skillsNamed(yield* agentOf(conversation), text)
          const result = yield* Effect.orDie(
            conversation.commit((tx) =>
              Effect.gen(function* () {
                const record = yield* tx.submission(sid)
                if (record === undefined || record.conversationId !== conversation.id) return "not_found" as const
                if (record.status !== "queued") return record.status === "placed" ? "already_placed" : "settled"
                const item = (yield* tx.doc(InboxDoc, conversation.id)).items.find((queued) => queued.id === sid)
                // Only a person's input says what a person wrote; the rest of the queue is Sigma's own.
                if (item === undefined || item.mode === "write" || item.entry?.kind !== INPUT_KIND) {
                  return "not_found" as const
                }
                const { entry } = item
                const data = { ...(entry.data as object), editedBy: author } as Record<string, unknown>
                if (text !== undefined && attached !== undefined) {
                  const queued: unknown = item.content
                  const kept = Array.isArray(queued) ? queued.filter((part) => part.type === "image") : []
                  item.content = userInput(text, attached, kept as Array<ImageContent>).content as typeof item.content
                  delete data.skills
                  if (attached.length > 0) data.skills = attached
                }
                entry.data = data as NonNullable<typeof entry.data>
                if (steer !== undefined) item.mode = steer ? "steer" : "followUp"
                return "updated" as const
              }),
            ),
          )
          if (result === "not_found") return yield* new NoSuchSubmission({ submission })
          return { result }
        }),
      ),
      "conversation/configure": writing(({ conversation: id, author, maxTurns }) =>
        Effect.gen(function* () {
          const conversation = yield* takingInput(id)
          yield* Effect.orDie(
            conversation.commit((tx) =>
              Effect.gen(function* () {
                yield* configure(tx, conversation.id, { maxTurns })
                yield* tx.appendEntry(conversation.id, { kind: CONFIGURED_KIND, data: { author, maxTurns } })
              }),
            ),
          )
        }),
      ),
      "usage/get": ({ conversation: id }) =>
        id === undefined
          ? Effect.orDie(harness.usage)
          : Effect.gen(function* () {
              const conversation = yield* find(id)
              const usage = yield* Effect.orDie(harness.session.snapshot(UsageDoc, conversation.id))
              return usage ?? { models: {}, tools: {} }
            }),
      "tasks/watch": () => watchTasks,
      // Held like a run, so an idle server outlives it and a stop waits for it; it commits nothing.
      "ephemeral/run": writing((payload) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* lifetime.hold
            yield* Effect.acquireRelease(
              SubscriptionRef.update(ephemerals, (count) => count + 1),
              () => SubscriptionRef.update(ephemerals, (count) => count - 1),
            )
            return yield* runEphemeral(providers, payload)
          }),
        ),
      ),
      "conversation/interrupt": writing(({ conversation: id, author, requestId }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          const withdrawn = yield* recordInterrupt(conversation, author, requestId)
          yield* Effect.orDie(interrupt(harness, conversation.id, author))
          return { withdrawn }
        }),
      ),
      // Sigma moves the calls its engine runs, a harness's process the calls it runs itself.
      "conversation/background": writing(({ conversation: id, call, author }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          return yield* Effect.orDie(
            harness.move(conversation.id, author, call, (calls) => moveHosted(conversation.id, calls)),
          )
        }),
      ),
      "job/stop": writing(({ conversation: id, job, author }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          // A worker's assignment in flight is a job no jobs document holds: stopping it interrupts the worker's run, as
          // stop_worker does, and the worker's own conversation says who did, as when a person interrupts it there.
          const workers = yield* Effect.orDie(harness.session.snapshot(AgentsDoc, conversation.id))
          const assigned = workerJobs(workers).find((each) => each.id === job)
          if (assigned !== undefined) {
            const worker = yield* find(assigned.conversation)
            yield* recordInterrupt(worker, author)
            return yield* Effect.orDie(worker.abort())
          }
          const refused = yield* Effect.orDie(stopJob(harness, conversation.id, job, author, stopsOneJob))
          if (refused === undefined) return
          switch (refused._tag) {
            case "unknown":
              return yield* Effect.fail(new NoSuchJob({ conversation: id, job }))
            case "ended":
              return yield* Effect.fail(new JobEnded({ job, state: refused.state }))
            case "not alone":
              return yield* Effect.fail(new CannotStopOneJob({ job, by: refused.by }))
          }
        }),
      ),
      "approval/resolve": writing(({ conversation: id, approval, author, allow }) =>
        Effect.gen(function* () {
          const conversation = yield* find(id)
          // An answer lets its call run: held like a submission's run, so the server stays up for it.
          const answered = yield* heldUntilIdle(
            Effect.orDie(
              conversation.commit((tx) =>
                answerApproval(tx, conversation.id, approval, { allow, author, at: Date.now() }),
              ),
            ),
          )
          if (answered === "unknown") return yield* Effect.fail(new NoSuchApproval({ approval }))
          return { accepted: answered === "accepted" }
        }),
      ),
      "status/watch": () => Stream.unwrap(Effect.as(lifetime.hold, status.watch(connectionQueue))),
      "client/shows": ({ conversation, author }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const shown = yield* wireId(harness, (yield* find(conversation)).id)
            yield* status.shows({ author, conversation: shown })
            return Stream.concat(Stream.make({ conversation: shown }), Stream.never)
          }),
        ),
      // Stops once the runs in flight settle; a run is never cut off by a stop. The line tells whoever watches the
      // server's stderr that the stop arrived.
      "server/stop": () =>
        Console.error("sigma stopping once its runs settle").pipe(
          Effect.andThen(Effect.ignore(quietFor("stop"))),
          Effect.andThen(afterReply(lifetime.stop)),
        ),
      "providers/list": ({ refresh }) => setup.providers(refresh ?? false),
      "models/list": ({ refresh }) => setup.models(refresh ?? false),
      // A sign-in is the connection's that started it: it ends cancelled once every connection that asked has closed.
      "auth/start": (payload, { client }) =>
        writing(({ provider, method }: typeof payload) =>
          setup.start(provider, method, (release) => connections.onEnd(client.id, release)),
        )(payload),
      "auth/respond": ({ provider, flow, response }) => setup.respond(provider, flow, response),
      "auth/cancel": ({ provider, flow }) => Effect.map(setup.cancel(provider, flow), (accepted) => ({ accepted })),
      "auth/logout": writing(({ provider }) => setup.logout(provider)),
      "auth/watch": () => Stream.unwrap(Effect.as(lifetime.hold, setup.watch)),
      "install/start": writing(({ provider }) => setup.install(provider)),
      "install/cancel": ({ provider }) => Effect.map(setup.cancelInstall(provider), (accepted) => ({ accepted })),
      "install/watch": () => Stream.unwrap(Effect.as(lifetime.hold, setup.watchInstalls)),
    })
  }),
)

/**
 * Writes that `author` interrupted the conversation, and withdraws the inputs that wait in its inbox, in one commit, so
 * what the `interrupted` entry lists is exactly what was withdrawn; answers that list.
 */
const recordInterrupt = (conversation: Conversation, author: Author, requestId?: string) =>
  Effect.orDie(
    conversation.commit((tx) =>
      Effect.gen(function* () {
        const taken = yield* withdrawQueuedInputs(tx, conversation.id, "aborted", inputWithdrawn)
        const withdrawn = taken.flatMap((item) => {
          if (item.entry?.kind !== INPUT_KIND) return []
          const { requestId, author } = item.entry.data as { requestId: string; author: Author }
          return [{ submission: Number(item.id), requestId, author, text: typedText(item.content) }]
        })
        yield* tx.appendEntry(conversation.id, {
          kind: INTERRUPTED_KIND,
          data: { author, ...(requestId === undefined ? {} : { requestId }), withdrawn },
        })
        return withdrawn
      }),
    ),
  )

// A person's input withdrawn while it waited says so in the transcript, under the requestId it was submitted
// with, so a client that lost its watch learns the input's fate from entries alone.
// Withdrawn by submission/withdraw, it names who withdrew it.
const inputWithdrawn = (tx: Tx, { conversationId, entry, data }: WithdrawnInput) =>
  entry?.kind === INPUT_KIND
    ? Effect.asVoid(
        tx.appendEntry(conversationId, {
          kind: WITHDRAWN_KIND,
          data: { requestId: (entry.data as { requestId: string }).requestId, ...data },
        }),
      )
    : Effect.void

/** What a person wrote: the first text of their input, before the skills it named. */
const typedText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : ((content as ReadonlyArray<{ type: string; text?: string }>).find((block) => block.type === "text")?.text ?? "")

/** The view as the wire carries it: kernel ids are plain numbers already. */
const toView = (view: ConversationView): View => view as unknown as View

const afterReply = (effect: Effect.Effect<void>) =>
  Effect.withFiber((handler) =>
    Effect.sync(() => {
      handler.addObserver(() => Effect.runFork(effect))
    }),
  )

/** The command `agy` runs to reach a bridge socket: this sigma's `mcp-bridge` (D14). */
const bridgeCommand = (socket: string) => {
  const main = join(import.meta.dir, "main.ts")
  return main.startsWith("/$bunfs")
    ? { command: process.execPath, args: ["mcp-bridge", socket] }
    : { command: process.execPath, args: [main, "mcp-bridge", socket] }
}

/** How the server's live Claude Code processes wait for their conversation's next run. */
export interface ClaudeLiveOptions {
  /** How long a Claude Code process stays live for its conversation's next run; default `IDLE_RELEASE`. */
  readonly idle?: Duration.Input
  /** How long a stopped run waits for Claude Code to end its turn before closing its process; default `STOP_TIMEOUT`. */
  readonly stop?: Duration.Input
  /** What the live processes keep time by; default the server's clock. Tests advance one. */
  readonly clock?: Clock.Clock
  /** An idle conversation with a long context compacts before its prompt cache expires: `claude_idle_compaction`. */
  readonly idleCompaction: boolean
}

export interface ServerOptions {
  /** How long the server outlives its last watch, run and live Claude Code process. */
  readonly idleGrace: Duration.Input
  /** How long a Claude Code process stays live for its conversation's next run; default `IDLE_RELEASE`. */
  readonly claudeIdle?: Duration.Input
  /** How long a stopped run waits for Claude Code to end its turn before closing its process; default `STOP_TIMEOUT`. */
  readonly claudeStop?: Duration.Input
  /** What the live Claude Code processes and `wait_worker` keep time by; default the server's clock. Tests advance one. */
  readonly clock?: Clock.Clock
  /** Show the home and change nothing: no run resumes, and calls that would change it are refused. */
  readonly readOnly?: boolean
  readonly providers: ProviderOptions
  readonly connectionQueue?: number
  /** Seconds `bash` lets a command run when its call gives no `timeout`; default the tool's. Tests shorten it. */
  readonly bashTimeout?: number
}

export const serverLayer = (home: Home, options: ServerOptions) =>
  RpcServer.layer(SigmaRpcs).pipe(
    Layer.provide(Handlers),
    Layer.provide(Layer.succeed(ConnectionQueue, options.connectionQueue ?? CONNECTION_QUEUE)),
    Layer.provide(connectionsLayer),
    Layer.provide(RpcServer.layerProtocolSocketServer),
    Layer.provide(readableNdJsonRpc),
    Layer.provide(homeSocketServer(home.socket)),
    Layer.provideMerge(
      KernelHarness.layer(
        home,
        options.readOnly === true,
        {
          ...(options.claudeIdle === undefined ? {} : { idle: options.claudeIdle }),
          ...(options.claudeStop === undefined ? {} : { stop: options.claudeStop }),
          ...(options.clock === undefined ? {} : { clock: options.clock }),
          idleCompaction: options.providers.config.claude_idle_compaction !== false,
        },
        options.providers.config.target_connector,
        options.bashTimeout,
      ),
    ),
    Layer.provideMerge(
      Providers.layer(
        options.readOnly === true
          ? { ...options.providers, openai: (id) => ({ ...options.providers.openai(id), readOnly: true }) }
          : options.providers,
      ),
    ),
    Layer.provideMerge(Lifetime.layer(options.idleGrace)),
  )

/** Serves the home until its lifetime ends: stopped, or idle past the grace. */
export const serve = (home: Home, options: ServerOptions) =>
  Effect.gen(function* () {
    const lifetime = yield* Lifetime
    yield* Console.error(`sigma ${VERSION} serving ${home.dir}`)
    yield* lifetime.ended
  }).pipe(Effect.provide(serverLayer(home, options)), Effect.scoped)
