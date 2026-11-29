# The timeline says what the TUI showed about workers, waits, scripts' calls, jobs and failed compactions

Six gaps the test client's author found (G1 to G7 of seed s-t2cnjc), closed before the TUI is deleted. The wire shape changes: `CallRow.agent.state` is optional, `CallRow.received` and `TimelineState.compactionFailed` are new.

## What a client reads now

- A worker's call row has no `agent.state`: the call answers when the worker starts, and `status/watch` says how the worker's tree stands.
- A `wait_worker` row has `received` (who, text, and `final` for the worker's answer); its `output` is what sigma told the model about the wait.
- A code-mode script's call reads `waiting` with the approval of the call it made.
- `timeline/rows` answers a call's `background` and job state.
- A call that started an agent has no `output` unless it failed.
- `state.compactionFailed` says why the newest compaction failed.

## Checked

- Each "Until the timeline's G<n> closes" comment is now an assertion. With the new tests on `906bbe5` and no product change, worker-card, codemode-nested-policy, claude-job-card, subagent-claude and compaction-live-status fail; with the change the 34 tests of `timeline.test.ts` pass.
- The stack test's new `background: "cut off"` assertion passes on `906bbe5` too: since the fold keeps a call alone as a row, the watch already said it.

## Review

One adversarial reader (Opus) read the diff before the last change. It confirmed one P1, fixed here: a wait that ended with nothing showed nothing, and the clamp message was dropped. The row now keeps sigma's message as `output` and `received` is empty, covered by the worker-wait wire test. It also asked that a received item say whether it is the worker's answer: `final`. It checked and found nothing wrong with: call ids containing "/", workers started from Claude Code or agy, failed agent calls, background hosted subagents, and when a compaction failure clears. The author and the reader are both Anthropic models.

## Gate

The first gate run failed once in conformance (evict mode) on upstream/test/harness-restart-failure.test.ts, "ends a tool call with an error result instead of running it again". The test sleeps 50 ms for a progress write before it kills the harness, and the gate ran on a loaded machine. Alone it passes 10 of 10 on this commit and 10 of 10 on 906bbe5; this landing changes nothing under packages/harness, packages/kernel or packages/conformance. Diagnosis and the fix wanted: seed s-zpzq0e.
