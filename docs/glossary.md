# Glossary

The glossary is Sigma's domain model, in the sense of domain-driven design.
Use these terms with these meanings in code, tests, docs, and conversation.

```text
home                    one directory of state, SIGMA_HOME; like a tenant
│                       (`Home`, packages/sigma/src/home.ts)
├─ server (at most 1)   the process that owns the home's store, runs its work,
│  │                    and serves its socket (`serve`,
│  │                    packages/sigma/src/server.ts)
│  ├─ engine (1)        the layer over the kernel that runs conversations,
│  │                    tools, compaction, inbox, and views (packages/harness)
│  └─ client (0..n)     a program connected to the server's socket that draws
│                       committed state and sends input; attn is one
│                       (`Client`, packages/sigma/src/client.ts)
├─ tree (0..n)          one root conversation (a conversation people started,
│  │                    or a worker) and every subagent owned under it
│  │                    (`TreeStatus`, packages/protocol/src/index.ts)
│  ├─ root conversation (1)
│  │                    a conversation people started or a worker, at the top of
│  │                    a tree (`Lineage.root`, packages/protocol/src/index.ts;
│  │                    `rootOf`, packages/sigma/src/conversations.ts)
│  ├─ status (1)        the tree's live state (`TreeStatus.status`,
│  │  │                 packages/sigma/src/status.ts)
│  │  ├─ idle           no conversation in the tree has a run working, and no
│  │  │                 approval waits
│  │  ├─ working        at least one conversation in the tree has a run
│  │  │                 working, and no approval waits
│  │  └─ waiting        at least one approval in the tree awaits a person's
│  │                    answer (distinct from `idle`, and from a kernel task
│  │                    waiting on child tasks)
│  └─ subagent (0..n)   a child conversation a harness owns and runs, such as
│                       Claude Code's Agent; sigma shows it as a conversation,
│                       but it takes no direct input (`TakesNoInput`,
│                       packages/protocol/src/index.ts; `hosted.job`,
│                       packages/hosted/src/job.ts)
├─ worker (0..n)        a child conversation sigma starts (`start_worker`), on
│  │                    any provider; it starts a tree of its own, takes input
│  │                    from people, and outlives its parent's run
│  │                    (packages/sigma/src/agents.ts)
│  ├─ worker path (1)   a worker's slash address across its parent
│  │                    conversation's workers, such as `/root/scout`
│  │                    (`TaskPathDoc`, packages/sigma/src/agents.ts)
│  └─ assignment (0..n in flight)
│                       a brief given to a worker by `start_worker` or
│                       `assign_worker`, in flight until the worker's
│                       answer to it is recorded (`Child.assignments`,
│                       packages/sigma/src/agents.ts)
└─ provider (1..n)      a named configuration in the home that reaches models,
   │                    with its own sign-in and health, and whether it
   │                    answers an ephemeral run (`ProviderSnapshot`,
   │                    packages/protocol/src/index.ts)
   ├─ driver (1)        the backend kind behind a provider: `claude`, `openai`,
   │                    `agy`, or `script` (`ProviderSnapshot.driver`,
   │                    packages/sigma/src/config.ts)
   └─ credential command (0..1)
                        a command that prints a ChatGPT provider's access
                        token, run in place of a sign-in sigma keeps; sigma
                        never refreshes or signs out what it prints
                        (`credential_command` in `config.toml`,
                        packages/models/src/chatgpt/command.ts)
ephemeral run           one prompt a provider answers with no tools, outside
                        any conversation: no conversation, no entries, no
                        run_end, and no usage are committed (`RunEphemeral`,
                        packages/protocol/src/index.ts; `runEphemeral`,
                        packages/sigma/src/ephemeral.ts)
code mode               a model acting by writing a program in place of calling
│                       tools one at a time, through the one `codemode` tool
│                       (`createCodemodeTool`,
│                       packages/codemode/src/codemode.ts)
└─ code mode program (1 per `codemode` call)
                        the JavaScript a model writes as the argument of one
                        `codemode` call. It calls the conversation's other
                        tools as nested calls, and after a restart it runs
                        again from the start with its finished calls answered
                        from the journal. A program that starts many agents
                        is still a code mode program: sigma has no workflow
                        or script format beside it (`CodemodeRunDoc`,
                        `CodemodeJournalDoc`, packages/codemode/src/codemode.ts)
```

```text
conversation            one transcript and the work done in it; like one chat
│                       (`ConversationRecord`, packages/kernel/src/records.ts;
│                       `ConversationInfo`, packages/protocol/src/index.ts)
├─ entry (0..n)         one immutable record in the transcript: a message,
│  │                    tool call, result, approval, reset, compaction, or
│  │                    run_end (`EntryRecord`, packages/protocol/src/index.ts)
│  └─ author (at most 1)
│                       who made a change: `{ id, name }` chosen by the client;
│                       sigma stores both on the change's entry, shows `name`,
│                       and interprets neither (`Author`,
│                       packages/protocol/src/index.ts)
├─ context (1)          the model messages derived from the transcript since
│                       the last reset or compaction (`ContextView`,
│                       packages/harness/src/context.ts; `ReadContext`,
│                       packages/protocol/src/index.ts)
├─ submission (0..n)    an input, passive write, or continue admitted to the
│                       conversation (`SubmissionRecord`,
│                       packages/kernel/src/records.ts; `Submit`,
│                       packages/protocol/src/index.ts)
├─ inbox (1)            the conversation's durable list of waiting submissions
│  │                    (`InboxDoc`, `inbox`, packages/harness/src/inbox.ts)
│  ├─ steer (0..n)      input submitted to enter the working run at its next
│  │                    step (`Submit.steer`, packages/protocol/src/index.ts;
│  │                    `InboxItem.mode: "steer"`)
│  └─ follow-up (0..n)  input submitted to wait until the working run ends,
│                       then start its own run (`InboxItem.mode: "followUp"`,
│                       packages/harness/src/inbox.ts)
├─ run (0..n, 1 at a time)
│  │                    one stretch of work from an input to its run_end
│  │                    (`LiveRun`, `live`, packages/harness/src/live.ts)
│  ├─ turn (1..n)       one model response and its tool calls (`LiveRun.turns`,
│  │                    `Configure.maxTurns`, packages/protocol/src/index.ts)
│  ├─ approval (0..n)   a tool call waiting for a person to allow or deny it;
│  │                    the first answer counts (`ApprovalsDoc`,
│  │                    `approvals`, packages/harness/src/approvals.ts;
│  │                    `ResolveApproval`, packages/protocol/src/index.ts)
│  └─ run_end (1)       the final entry (`run_end`) of a run, naming its
│                       outcome: `answered`, `interrupted`, `failed`, or
│                       `restart_limit` (`RunEnd`,
│                       packages/protocol/src/index.ts)
├─ job (0..n)           work that can outlive the run that started it, whoever
│  │                    runs it: a command sigma started in the background,
│  │                    or a harness's background command or subagent
│  │                    (`JobRecord`, `jobs`,
│  │                    packages/harness/src/jobs.ts). A worker with an
│  │                    assignment in flight is listed as one, with no
│  │                    record, job task or job report (`workerJobs`,
│  │                    packages/sigma/src/agents.ts)
│  ├─ move (at most 1)  a person turning a call that holds a run into the job
│  │                    while it runs: the call gets its result at once, and
│  │                    its work goes on unbroken. Sigma moves a call of its
│  │                    own tools and names the person in the result; a
│  │                    harness moves its own call, in its own words, and may
│  │                    move one unasked, as Claude Code does to a command at
│  │                    the command's timeout (`conversation/background`,
│  │                    `runMovable`, packages/harness/src/job.ts;
│  │                    `Connection.background`, the `job-moved` frame,
│  │                    packages/hosted/src/adapter.ts)
│  ├─ job task (1)      the background, conversation-owned kernel task that
│  │                    holds the job; aborting it stops the job (`command`,
│  │                    packages/harness/src/job.ts; a subagent's
│  │                    `hosted.job`, packages/hosted/src/job.ts)
│  └─ job report (at most 1)
│                       the entry (`job_report`) telling the conversation a
│                       job ended, under the job's name, as input by no person;
│                       a stopped job's report names who stopped it
│                       (`JobReport`, packages/harness/src/jobs.ts)
└─ model (1)            the provider, optional model id, and optional effort
   │                    the conversation answers with (`ModelSelection`,
   │                    packages/protocol/src/index.ts)
   └─ effort (at most 1)
                        how much reasoning the model uses
                        (`ModelSelection.effort`)
fork                    a conversation created from an earlier entry of another
                        conversation, inheriting its transcript up to that entry
                        (`ConversationRecord.parent`,
                        packages/kernel/src/records.ts; `Fork`,
                        `ConversationInfo.fork`, packages/protocol/src/index.ts).
                        `conversation/fork` creates an ownerless root
                        conversation; `start_worker` can create a forked worker
reset                   an entry (`reset`) that starts an empty context with
                        an optional handoff, keeping the raw transcript
                        (`Reset`, packages/protocol/src/index.ts; `ResetEntry`,
                        packages/harness/src/entries.ts)
compaction              replacing an older prefix of context with a summary
                        entry (`compaction`), keeping the raw transcript
                        (`CompactionTask`, packages/harness/src/compaction.ts;
                        `Compact`, packages/protocol/src/index.ts)
```

```text
harness                 a program that runs its own model loop, tools, and
│                       session, which sigma drives as a process: Claude Code
│                       or agy (`Adapter`, packages/hosted/src/adapter.ts)
└─ hosted run (0..n)    a run of a conversation served by a harness
   │                    (`claude.run`, `agy.run`) rather than sigma's own loop
   │                    (`generation`), committing every step to sigma's
   │                    transcript (`hostedRunTasks`, packages/hosted/src/run.ts)
   └─ wake run (0..n)   a hosted run started when a harness acts on its own;
                        held job reports are its input, and sigma sends the
                        harness nothing (`wakeHosted`,
                        packages/sigma/src/server.ts)
```

```text
target                  the computer a conversation's tools act on, named by an
│                       opaque id fixed at start; `local` is the server's own
│                       machine, the default (`StartConversation.target`,
│                       `LOCAL_TARGET`, packages/protocol/src/index.ts)
├─ instance (1 at a time)
│                       the machine or container behind the target now; it can
│                       restart or be replaced (`TargetPair.instance`,
│                       packages/sigma/src/targets.ts; `AgentHello.instance`,
│                       packages/env/src/protocol.ts)
├─ files (1 at a time)  the storage behind the conversation's working folder;
│                       a restart keeps it, a replacement does not
│                       (`TargetPair.files`, `AgentHello.files`)
└─ sigma-env (1 per instance)
                        sigma's program on the instance; it runs the
                        conversation's file and shell calls
                        (packages/env/src/agent.ts)
connector               the command, set by whatever runs sigma
                        (`target_connector` in `config.toml`), that opens a
                        pipe from the server to a target's current instance
                        (`openTargets`, packages/sigma/src/targets.ts)
remote conversation     a conversation whose target is not `local` (`!isLocal`,
                        packages/sigma/src/targets.ts)
remote hands            how a remote conversation runs Claude Code: its own
                        tools off, acting only through sigma's tools
                        (`usesRemoteHands`, packages/hosted/src/adapter.ts)
```

A conversation's workers, subagents, and forks share its target. Sigma does not
name who provides a target, or what kind of host it is.

```text
store (1 per home)      the SQLite database (`kernel.sqlite`) holding all
│                       durable state (`Storage`,
│                       packages/kernel/src/storage.ts)
├─ commit (0..n)        one atomic write to the store; the only way state
│                       changes, and what clients are shown (`Session.commit`,
│                       packages/kernel/src/session/session.ts)
├─ task (0..n)          durable work the kernel runs in phases, each safe to
│                       rerun from its top: a run, tool call, compaction,
│                       worker, or hosted job (`TaskRecord`,
│                       packages/kernel/src/records.ts; `WatchTasks`,
│                       packages/protocol/src/index.ts)
└─ document (0..n)      mutable JSON state the kernel keeps beside the
                        transcript, scoped to the home, a conversation, or a
                        task, such as `inbox`, `live`, or
                        `approvals` (`DocumentRecord`,
                        packages/kernel/src/records.ts; `defineDoc`,
                        packages/kernel/src/documents/definition.ts)
kind                    the name that says what an entry, document or task is,
                        stored with it and read by clients. It names the thing
                        in this glossary's words, in snake_case: `user`,
                        `live`, `run_end`. A kind every conversation can have
                        has no prefix; one that belongs to a single mechanism
                        has that mechanism's name: `hosted.`, `codemode.`,
                        `claude.`, `agy.`. The package that defines it never
                        shows, so moving code renames nothing
view                    what a client watches of a conversation: its entries
                        through a window and its documents, then the changes
                        each commit makes to them (`View`, `Watch`,
                        packages/protocol/src/index.ts; `ConversationView`,
                        packages/harness/src/view.ts)
timeline                what a client draws of a conversation: its rows and its
│                       state, made from the view and never stored; like a
│                       rendered chat (`Timeline`, `WatchTimeline`,
│                       packages/protocol/src/index.ts; `projectTimeline`,
│                       packages/sigma/src/timeline/project.ts)
├─ row (0..n)           one thing a person sees in the chat, oldest first: a
│  │                    message, a call, or a notice; it gathers what several
│  │                    entries and documents say about that one thing
│  │                    (`TimelineRow`)
│  ├─ call row          one tool call with its approval, answer, result and
│  │                    duration, and a kind that says what it does whichever
│  │                    harness named the tool (`CallRow`, `ToolKind`;
│  │                    `presentCall`, packages/sigma/src/timeline/present.ts)
│  ├─ live row          a row still being written, from the run's live
│  │                    document; its text grows by appends, and it keeps its
│  │                    place when its entry is committed
│  │                    (`AssistantRow.streaming`)
│  └─ work row          two or more calls that a run that is over made in a
│                       row, folded into one row a client can unfold; what
│                       the model said stays a row (`WorkRow`; `fold`,
│                       project.ts; `TimelineRows`)
├─ state (1)            what holds now, not what happened: the status, the
│                       approvals that wait, the inbox, background jobs, the
│                       model and usage (`TimelineState`)
└─ change (0..n)        the operations that turn the timeline a client holds
                        into the newest one; a client that reads slowly gets
                        fewer, larger changes (`TimelineChange`;
                        `diffTimeline`, packages/sigma/src/timeline/diff.ts)
```

## Tech debt

### Legacy names

Temporary debt. Read the old name as the new term. Never write the old name.

- feedback → steer or follow-up (not in Sigma's protocol; hides whether input
  enters the working run or waits until it ends)
- task (for a worker's execution or brief) → run (or submission; `task` names
  a kernel `TaskRecord`)
- task, task_name (for `/root/<name>`) → worker path (`task` names a kernel
  `TaskRecord`)
- turn (for a whole run or a harness's active stretch) → run (`turn` is one
  model response and its tool calls)
- harness (for `packages/harness`, `Harness`) → engine (`harness` names an
  external program Sigma drives: Claude Code or `agy`)
- subagent (for a worker Sigma started) → worker (`subagent` names a child a
  harness owns)
- subagent (for both workers and subagents) → workers and subagents, or child
  conversation (keeps `worker` and `subagent` distinct)
- queue (for the `inbox` document) → inbox (`inbox` is the wire and engine term)
- `pi.<kind>`, `sigma.<kind>` (an entry, document or task kind) → the kind
  without its prefix, as `user`, `live`, `run_end`; `sigma.user` → `input`,
  `sigma.model` → `model_changed`, `pi.provider` → `provider_session`
- ask (for a waiting approval) → approval (`approval` is the wire term;
  avoids colliding with attn's `ask`)
- thinkingLevel, thought_level → effort (`effort` is the wire and CLI term)
- provider instance, instance (for a configured provider) → provider
  (`instance` names the machine or container behind a `target`)
- session (for a conversation) → conversation (`session` names the kernel's
  home-wide commit line or a harness's own session)
- script, workflow (for the JavaScript a model writes for `codemode`) → code
  mode program (`script` names the provider driver that plays a scripted model
  in tests, and a person's own program that calls sigma from outside)

### Changes to make

- Rename `packages/harness` (`Harness`) to `engine`.
- Rename `Lineage.task`, `TaskPathDoc`, and `start_worker.task_name` to
  `worker path`, and replace `new_task` / "follow-up task" wording in
  `packages/sigma/src/agents.ts`.
- Rename `SubagentOriginDoc` and update `Lineage`, `ListConversations`, and
  `TreeStatus` annotations in `packages/protocol/src/index.ts` so `subagent`
  never names a `worker`.
- Update `stop_worker` (`packages/sigma/src/agents.ts`) and `packages/hosted`
  comments that say `turn` when they mean `run`.
- Replace `script` with `code mode program` in `packages/codemode`: its README,
  the `codemode` tool description and prompt section, and its comments.
