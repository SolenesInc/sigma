# The chat keeps what the model said

When a run is over, the timeline no longer folds everything before the last answer into one row. Two or more calls
made in a row fold into one work row; what the model said between calls stays, and so does a call alone.

Before, a finished run read as prompt, "Worked for 12s", answer, and what the model said on the way (a diagnosis, a
plan the person asked for) was inside the fold. Now it reads as prompt, words, "2 edits in 1 file", words, a call,
answer.

Opening a work row (`timeline/rows` with its `from`, `to` and `unfolded`) answers only the calls and thoughts
of the range. Nothing uses the timeline yet, so no client changes.
