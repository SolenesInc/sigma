# The test client opens work rows by their id

`timeline/rows` dropped `unfolded` for opening a work row by its id (13ba3aa), and the test client still sent the old flag, so `worker-card` failed on main after both landed. The client's unfolded rows, and `drive.ts timeline --unfolded`, now open each work row of the watched timeline by its id.
