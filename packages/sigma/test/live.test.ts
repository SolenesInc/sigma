// Live: a journey played on the real Claude Code, the one `bun install` brings, whose model is the model server playing
// the journey's tape. No account is reached (harness-env.ts). The run fails when Claude Code asked something the tape
// did not expect, or left an exchange of the tape unasked.
import { expect, setDefaultTimeout, test } from "bun:test"
import { TEST_TIMEOUT } from "./support/raw.ts"
import { claudePlayEnv } from "./support/harness-env.ts"
import {
  AGENT_MOVED_CALL,
  AGENT_MOVED_PROMPT,
  BASH_MOVED_COMMAND,
  BASH_MOVED_PROMPT,
  jobsOf,
  journeys,
  openSession,
  RECALL,
  REMEMBER_KIWI,
  REMEMBER_PLUM,
  STOPPED_AT_END_PROMPT,
} from "./support/journeys.ts"
import { ModelServer } from "./support/model-server.ts"
import type { EntryRecord } from "@sigma/protocol"
import { runEnds, transcript, type ViewWatch } from "./support/server.ts"

// TEST_TIMEOUT is a tripwire here too: the file's four journeys ran in 6 to 7 s together alone, ten runs in a row, and in 19
// to 26 s each run of ten beside twice as many CPU spinners as cores (scripts/under-load.ts).
setDefaultTimeout(TEST_TIMEOUT)

const jobs = (watch: ViewWatch) => (watch.view().docs["jobs"] as { jobs?: object } | undefined)?.jobs ?? {}

/** The text of each call's result in `entries`, by call. */
const results = (entries: ReadonlyArray<EntryRecord>) =>
  Object.fromEntries(
    entries
      .filter((entry) => entry.kind === "tool_result")
      .map((entry) => {
        const message = entry.model![0] as { content: Array<{ text?: string }>; toolCallId: string }
        return [message.toolCallId, message.content.map((block) => block.text ?? "").join("")]
      }),
  )

test("job-move, claude-command-job, claude-wake: the real Claude Code moves a running command to the background when a person asks, so the command is a job, its call reads Claude Code's word of the move, the run answers, and the command's end starts a run with its report", async () => {
  const journey = journeys.bash_moved!
  await using model = ModelServer.play("bash_moved", "claude")
  using play = claudePlayEnv(model.url)
  await using session = await openSession(journey, { env: play.env }, model)
  await journey.play(session)
  expect(model.problems()).toEqual([])

  const [job] = jobsOf(session.view)
  expect(jobsOf(session.view)).toEqual([
    expect.objectContaining({ by: "Claude Code", kind: "command", title: "Wait for go", state: "done" }),
  ])
  expect(results(session.seen())).toEqual({
    [BASH_MOVED_COMMAND]: expect.stringMatching(
      new RegExp(`^Command was manually backgrounded by user with ID: ${job!.task}\\.`),
    ),
  })
  expect(transcript(session.seen())).toEqual([
    `user: ${BASH_MOVED_PROMPT}`,
    "assistant: ",
    "assistant: moved on",
    "run_end: answered",
    'report: Background command "Wait for go" completed (exit code 0)',
    "assistant: it finished",
    "run_end: answered",
  ])
  expect(session.seen().find((entry) => entry.kind === "job_report")!.data).toMatchObject({
    job: job!.task,
    by: "Claude Code",
    call: BASH_MOVED_COMMAND,
    status: "done",
  })
})

test("job-move, claude-job-report, subagent-claude: the real Claude Code moves a subagent that holds the run to the background when a person asks, so the subagent is a job, the parent goes on, and the subagent's end is reported in the parent", async () => {
  const journey = journeys.agent_moved!
  await using model = ModelServer.play("agent_moved", "claude")
  using play = claudePlayEnv(model.url)
  await using session = await openSession(journey, { env: play.env }, model)
  await journey.play(session)
  const subagent = await session.subagent()
  await subagent.until((watch) => runEnds(watch.seen()).length > 0)
  expect(model.problems()).toEqual([])

  expect(jobsOf(session.view)).toEqual([
    expect.objectContaining({
      by: "Claude Code",
      kind: "agent",
      title: "Helper",
      call: AGENT_MOVED_CALL,
      state: "done",
    }),
  ])
  expect(results(session.seen())).toEqual({
    [AGENT_MOVED_CALL]: expect.stringMatching(/^Async agent launched successfully/),
  })
  expect(transcript(session.seen())).toEqual([
    `user: ${AGENT_MOVED_PROMPT}`,
    "assistant: ",
    "assistant: moved on",
    'report: The background agent "Helper" completed: helped',
    "assistant: helped",
    "run_end: answered",
  ])
  expect(transcript(subagent.seen()).slice(-2)).toEqual(["assistant: helped", "run_end: answered"])
})

test("claude-subagent-command, subagent-claude, claude-environment: the real Claude Code ends a foreground subagent's background command with the subagent, so neither conversation has a job, and tells its model that sigma started it", async () => {
  const journey = journeys.subagent_command_stopped_at_end!
  await using model = ModelServer.play("subagent_command_stopped_at_end", "claude")
  using play = claudePlayEnv(model.url)
  await using session = await openSession(journey, { env: play.env }, model)
  await journey.play(session)
  const subagent = await session.subagent()
  await subagent.until((watch) => runEnds(watch.seen()).length > 0)
  // First, so a request the tape did not expect is the failure shown, with its lane, turn and content.
  expect(model.problems()).toEqual([])

  expect(transcript(session.seen())).toEqual([
    `user: ${STOPPED_AT_END_PROMPT}`,
    "assistant: ",
    "assistant: started",
    "run_end: answered",
  ])
  expect(transcript(subagent.seen()).slice(-2)).toEqual(["assistant: started", "run_end: answered"])
  expect(jobs(session.view)).toEqual({})
  expect(jobs(subagent)).toEqual({})
  expect([...model.agents]).toEqual([
    expect.stringMatching(/^claude-cli\/\S+ \(external, sigma, agent-sdk\/\S+, client-app\/sigma\)$/),
  ])
})

// The fork and resume journeys' tapes expect each request's whole history: a session that did not carry what was said
// before is a request the tape refuses, and the play fails naming what the model was sent.

test("claude-resume, fork-at-entry: the real Claude Code forks a conversation mid-way and at its end, and each fork's model is sent exactly what the conversation held at that entry", async () => {
  const journey = journeys.fork_mid_and_end!
  await using model = ModelServer.play("fork_mid_and_end", "claude")
  using play = claudePlayEnv(model.url)
  await using session = await openSession(journey, { env: play.env }, model)
  await journey.play(session)
  expect(model.problems()).toEqual([])

  const remembered = [`user: ${REMEMBER_PLUM}`, "assistant: noted", "run_end: answered"]
  expect(transcript(session.seen())).toEqual([
    ...remembered,
    `user: ${REMEMBER_KIWI}`,
    "assistant: noted",
    "run_end: answered",
  ])
  const [mid, end] = session.forks.map((fork) => transcript(fork.seen()))
  expect(mid!.slice(-3)).toEqual([`user: ${RECALL}`, "assistant: PLUM", "run_end: answered"])
  expect(end!.slice(-3)).toEqual([`user: ${RECALL}`, "assistant: PLUM KIWI", "run_end: answered"])
})

test("claude-resume: the real Claude Code resumes a conversation's session after its server was killed, and its model is sent what was said before the kill", async () => {
  const journey = journeys.remembers_after_kill!
  await using model = ModelServer.play("remembers_after_kill", "claude")
  using play = claudePlayEnv(model.url)
  await using session = await openSession(journey, { env: play.env }, model)
  await journey.play(session)
  expect(model.problems()).toEqual([])

  expect(transcript(session.seen())).toEqual([
    `user: ${REMEMBER_PLUM}`,
    "assistant: noted",
    "run_end: answered",
    `user: ${RECALL}`,
    "assistant: PLUM",
    "run_end: answered",
  ])
})

test("claude-session-gone: the real Claude Code that no longer holds a conversation's session is given a fresh one, and its model is sent the conversation so far as a record", async () => {
  const journey = journeys.retold_after_session_lost!
  await using model = ModelServer.play("retold_after_session_lost", "claude")
  using play = claudePlayEnv(model.url)
  await using session = await openSession(journey, { env: play.env }, model)
  await journey.play(session)
  expect(model.problems()).toEqual([])

  expect(transcript(session.seen())).toEqual([
    `user: ${REMEMBER_PLUM}`,
    "assistant: noted",
    "run_end: answered",
    `user: ${RECALL}`,
    "assistant: PLUM",
    "run_end: answered",
  ])
})
