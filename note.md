# A background job announced as a run is stopped is no longer lost

When a person interrupts a hosted run, the hosted process takes the cut-off turn's frames itself until the harness ends the turn. It kept only what the turn spent and dropped the rest. A background job the harness announced in that window, or a command it moved to the background there, was dropped too: the work went on, but nothing listed it, `job/stop` could not name it, and an interrupt of the idle conversation did not stop it.

The stop now keeps those frames with the turn's usage, and the next run records the job. The rest of the cut-off turn is still dropped.

One limit stays: the record is made by the next run, since the stopped run can commit nothing more. Until the person's next prompt, or the run the job's end starts, the job is still unlisted.

Proven on the scripted connection, which can order the frames exactly. No recording of Claude Code holds that order.
