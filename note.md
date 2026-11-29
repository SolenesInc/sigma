# Tests and drive.ts read the timeline, not the TUI

The TUI is going (s-t2cnjc). Two changes make that safe:

- **A test client** (`packages/sigma/test/support/client.ts`) starts and opens conversations, says input, answers approvals and holds each conversation's timeline over raw JSON-RPC. New wire and stack tests on it now guard each server promise that only a screen test guarded: queue and steer state, model, usage, retry and compaction status, nine notices, worker and job cards, a denied call, skills and images, a Claude subagent, a job cut off by a restart, authors at launch, a server that cannot start, and terminal sign-in and its cancel. The screen tests stay until the TUI is deleted.
- **drive.ts drives a conversation with no terminal**: `say`, `allow`, `deny`, `interrupt`, `timeline` (`--until`, `--shows`, `--unfolded`, `--json`, `--save`), and `client`, which keeps the server up between steps as an open TUI did. The feature map's recipes for server, protocol and CLI promises use them. Proof of what a client shows is a saved timeline print. Steps for the 21 TUI-only use cases stay, labeled.

Trade-off: where the timeline shows less than the TUI did, both the tests and the recipes record what the timeline shows today and say so; the gaps went to the timeline's owner (s-b7122f). A `deadline` in the test support now clears its timer, so a drive.ts command exits when it is done instead of 90 s later.
