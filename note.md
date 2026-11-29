# Opening a work row answers only its own calls

A correction to the fold that landed an hour ago, found by a read of the landed commit. When one response held calls
with words between them, two work rows could name the same entry, and opening one showed the other's calls as well.

A client now opens a work row with `timeline/rows` and the row's `id` as `work`, beside its `from` and `to`. This
replaces `unfolded`. Nothing uses the timeline yet, so no client changes.
