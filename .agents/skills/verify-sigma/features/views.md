# Watches and views

Clients and extensions follow conversations and documents through windowed views and in-process observers.

## Sub-features

- `view-watch` [kernel] Conversation watch (R477-527, §9): Every client follows a conversation live
- `view-resume` [kernel] Resume a watch from a position (§9.3): A reconnect gets only what it missed
- `view-window` [kernel] Conversation view with a window, minimum 50, up to twice (§9.3): A long conversation opens instantly
- `watch-rpc` The client path for Conversation view with a window, minimum 50, up to twice (§9.3): A long conversation opens instantly
- `view-transcript` [kernel] `ConversationTranscript` items (§9.3): A client gets a ready model of the transcript
- `view-gap` [kernel] Transcript gap marker (§9.3): A client knows history is missing and where
- `view-load-earlier` [kernel] `earlier`, `loadEarlier` (§9.3): Scroll back and load more
- `view-fill-gap` [kernel] `fillGap` (§9.3): A reconnecting client repairs a hole
- `doc-watch` [kernel] Watch a document, `watchDoc` (R816-853, §9.1): A client or extension follows any state
- `view-documents` [kernel] Documents on the conversation view (§9): One subscription carries agent, usage and extension state
- `observer-conversation` [kernel] Observers for in-process code (§9.2): An extension reacts to changes, each with its own queue
- `observer-commits` [kernel] `observeCommits` (§4): Extensions see every commit
- `view-slow-folding` [kernel] Slow-watcher folding and 10,000-op root replacement (§9.2): A slow client catches up with merged changes rather than being dropped
- `view-live` [kernel] Live state, `live` (§8.2): Clients see partial answers and running tools
- `view-reasoning` [kernel] Reasoning streamed live (§8.2): People see the model thinking
- `view-partial-arguments` [kernel] Partial tool arguments streamed (`harness/partial-changes`): See a file being written as it is generated
- `view-run` [kernel] A run as the view shows it: turns, partials, tool rounds, and a late joiner.
- `view-watch-end` [kernel] A watch ends once, and `closed` or `stop()` gives its end reason and last value.

## How to get to it

### People

None.

### Agents

- Call `conversation/watch`, with an optional `window` of `from`, `min` and `max`.

## Driving it with drive.ts

Preconditions: a run made with `drive.ts r up`, so Sigma echoes `You said: <prompt>`.

- **Watch.** Run `drive.ts r serve`, take the id from
  `drive.ts r rpc conversation/start '{"author": {"id": "ada", "name": "ada"}, "cwd": "/tmp"}'`, and run
  `drive.ts r watch <id> --submit 'a b c d e f g h i j k l m n o p q r s t u v w x y z one two three four five six seven eight nine ten' --until run_end --save answer`
  (a prompt this long streams; a short one ends before any live text
  commits): the first line is `{"_tag": "view", ...}` with `entries` and `docs`, then one
  `{"_tag": "change", "ops": [...]}` per commit, live words as `"a"` ops on
  `docs.live.generation.message`, and the entries `input`,
  `assistant` and `run_end` spliced into `entries`. A fresh
  `drive.ts r watch <id> --save fresh` shows the same entries in its first
  view, and `--from <entry id>` starts the window at that entry.

## Sources

Feature ledger area P: spec §4, §8.2, §9; README Watching a Conversation; examples 04-watches, 20-late-join, 31-transcript, 36-durable-views.

## Contexts

None.

## Tests

Wire, `packages/sigma/test/wire.test.ts`:

- watch-rpc: a watch through a window opens on the newest entries, and from a position gets only what followed
- watch-rpc: a window that is not one is refused by name, and the connection's other watches go on

Package, `packages/harness/test/partial-changes.test.ts`:

- view-partial-arguments: a call that ends between a partial's capture and its commit keeps the arguments streamed so far
- view-partial-arguments: a call already committed that ends before its next commit keeps the newer arguments
- view-live: a partial copied ahead of the text events seen commits the copied text, never the deltas twice

Package, `packages/hosted/test/partial.test.ts`:

- view-live: a hosted run's answer reaches a watching client as the text each commit added, never the whole message again

Package, `packages/harness/test/view.test.ts`:

- view-resume, view-gap, view-fill-gap: a client reconnecting from its position gets what it missed, or a gap it fills
- view-load-earlier: a loader that throws building its load fails that call, and the next call loads

Package, `packages/harness/test/harness.test.ts`:

- doc-watch: a document watch a task keeps past its handler ends with the invocation

Package, `packages/kernel/test/documents.test.ts`:

- doc-watch: a watch gets each commit's change while it keeps up, a retirement, then the next incarnation whole
- doc-watch: closing the Session ends the watch's stream
- doc-watch: a watch whose scope ends completes its stream, also for a consumer outside the scope
- view-slow-folding: a stalled watch neither slows commits nor grows, and resumes with one root replacement

## Gotchas

None recorded yet.
