# fix: worker-gemini-parent hang

`worker-gemini-parent, worker-answer` (agy.test.ts) hung on macOS CI in run 45501887113. The test's scripted worker answered at once, racing the fake agy's
replay of a recording in which the answer came while `wait_worker` waited. When
the worker won the race, sigma steered its answer to agy as a prompt (correct,
and a real agy follows it), but a replay can't change course. It called
`wait_worker` on an empty inbox and waited past the deadline.

The worker now holds its answer until it is held and Gemini's `wait_worker` call
is committed. It waits for the worker to be held because macOS `fs.watch` can
miss a hold file created within a few ms of the watcher starting.

Paired runs under load (24 copies × 15): 29/360 and 27/360 hung before (de98c78,
main), 0/720 after. Test-only: no product change, and no culprit commit.
