// What a client watching a hosted run sees while the harness writes its answer, through the scripted adapter of
// `support/scripted.ts`: the rule is the hosted run's, whatever harness serves it.
import { expect, test } from "bun:test"
import { Effect, Queue, Stream } from "effect"
import type { Op } from "@sigma/delta"
import { answered, entries, idle, lines, open, run, said } from "./support/scripted.ts"

/** The operations of a change that write `live.generation`, the answer being written. */
const onGeneration = (ops: ReadonlyArray<Op>) =>
  ops.filter((op) => {
    const path = op[1]
    return Array.isArray(path) && path[0] === "docs" && path[1] === "live" && path[2] === "generation"
  })

test("view-live: a hosted run's answer reaches a watching client as the text each commit added, never the whole message again", async () => {
  await run(
    Effect.gen(function* () {
      // Every text frame commits, so each is a change of its own; the default throttle only spaces them out.
      const scripted = yield* open({ progress: { partialIntervalMs: 0 } })
      const { conversation } = scripted
      const watch = yield* conversation.watch()
      const writes = yield* Queue.unbounded<ReadonlyArray<Op>>()
      yield* Effect.forkScoped(
        Stream.runForEach(watch.changes, (change) => {
          const ops = onGeneration(change.ops)
          return ops.length === 0 ? Effect.void : Queue.offer(writes, ops)
        }),
      )
      yield* conversation.submit({ type: "input", content: "count" })
      const process = yield* Effect.promise(() => scripted.firstOpened)
      yield* Effect.promise(() => process.untilSent(1))
      process.say({ type: "text", delta: "one two " })
      const first = yield* Queue.take(writes)
      // The next words come only once the client holds this change, so no fold joins the two commits.
      process.say({ type: "text", delta: "three" })
      const second = yield* Queue.take(writes)
      process.say(said("one two three", "r1"), answered, idle)
      yield* conversation.waitForIdle

      expect(first).toMatchObject([
        ["s", ["docs", "live", "generation"], { message: { content: [{ type: "text", text: "one two " }] } }],
      ])
      expect(second).toEqual([["a", ["docs", "live", "generation", "message", "content", 0, "text"], "three"]])
      expect(lines(yield* entries(conversation))).toEqual(["user: count", "assistant: one two three", "run_end"])
    }),
  )
})
