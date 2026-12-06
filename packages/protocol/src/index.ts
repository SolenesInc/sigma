// The protocol clients speak to the server: JSON-RPC over the home's socket, one call per line. A client watches a
// conversation's view: the view through a window first, then the operations each commit applies to it. `bun run
// schema` prints it to `schema/sigma.schema.json`.
import { Schema } from "effect"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"

/**
 * The protocol `initialize` answers to every client, whichever it asked for: the version of attn's app-server contract
 * whose methods Sigma serves in the shapes it declares here. A server answering 9 serves `conversation/background`,
 * which moves a running call to the background, and `job/stop`, shows a call whose work is a job with `background`
 * on its call row, names who runs each item of `TimelineState.jobs` (`by`), lists a worker with an assignment in
 * flight there as an item of kind `agent`, and carries the `agents` document in the view; one answering 8 may lack
 * any of them.
 * A server answering 8 keeps a conversation's jobs in the
 * `jobs` document, each naming who runs it (`by`), and tells a job's end in a `job_report` entry, whose data names
 * `by` too; one answering 7 used `hosted.jobs` and `hosted.report`, without `by`. One answering 7 names its entry, document and task
 * kinds by what they are, with no `pi.` or `sigma.` prefix: `user`, `assistant`, `tool_result`, `run_end`, `input`
 * (a person's input), `live`, `usage` and the rest; one answering 6 used the prefixed names. One answering 6
 * signs in by `paste_code` and by a browser only, with no short-code sign-in, ends a sign-in cancelled once every
 * connection that started it has closed, names each provider with what people see it called (`name`), and names a run that ended because its provider is
 * signed out with `reason: "signed_out"` and the provider on its end row; one answering 5 may lack any of them. One answering 4
 * lists an agy provider whose program is missing as `not_installed`, says of each provider whether it `canInstall` it,
 * and serves `install/start`, `install/cancel` and `install/watch`. One answering 3 serves `timeline/watch`, answers
 * `initialize` with its `pid`, and names an
 * interrupt's `requestId` on its interrupted row with the inputs it took back; one answering 2 may lack any of them. A
 * client compares the answer itself.
 */
export const PROTOCOL_VERSION = 9

/** Why a run ended without an answer, when a client acts on it: `signed_out`, its provider's account is gone. */
export const EndReason = Schema.Literals(["signed_out"])
export type EndReason = typeof EndReason.Type

export const ConversationId = Schema.String.annotate({
  description: "A conversation's id: the one its client chose at conversation/start, or else the number it gave.",
})
export type ConversationId = typeof ConversationId.Type

export const Json = Schema.Unknown.annotate({ description: "Any JSON value." })

/**
 * Who made a change: two strings the client chooses, such as `{ id: "person:p-7k3f9m", name: "Erika" }`. Sigma stores
 * both on the change's entry, shows the name, and never interprets either.
 */
export const Author = Schema.Struct({
  id: Schema.String.annotate({ description: "Who it is to the program that runs sigma; sigma never reads it." }),
  name: Schema.String.annotate({ description: "What people see." }),
})
export type Author = typeof Author.Type

export const EntryRecord = Schema.Struct({
  id: Schema.Int,
  conversationId: Schema.Int,
  kind: Schema.String.annotate({
    description:
      "user, assistant and tool_result carry model messages in `model`; run_end says how a run ended in `data`, approval who answered a call, withdrawn which input was withdrawn before it ran.",
  }),
  model: Schema.optionalKey(Schema.Array(Json)),
  data: Schema.optionalKey(Json),
  head: Schema.optionalKey(Schema.Int),
  edits: Schema.optionalKey(Schema.Array(Json)),
  byTaskId: Schema.optionalKey(Schema.Int),
}).annotate({ description: "One immutable transcript record." })
export type EntryRecord = typeof EntryRecord.Type

export const Outcome = Schema.Literals(["answered", "interrupted", "failed", "restart_limit"])
export type Outcome = typeof Outcome.Type

export const RUN_END_KIND = "run_end"

/** An entry `{ author, selection }`: someone switched the conversation's model; it answers with it from the next run on. */
export const MODEL_CHANGED_KIND = "model_changed"

/** A person's input: the entry its user message is placed as, with data `{ author, requestId }`, and `editedBy` when someone changed it while it waited. */
export const INPUT_KIND = "input"

/**
 * A person's input withdrawn while it waited, with data `{ requestId, author? }`: `author` when someone withdrew it
 * with submission/withdraw; none when an interrupt or a failed run withdrew what waited.
 */
export const WITHDRAWN_KIND = "withdrawn"

/** An entry `{ author }`, a conversation's first: someone started it with conversation/start. */
export const STARTED_KIND = "started"

/** An entry `{ author }`, a fork's first of its own: someone forked it with conversation/fork. */
export const FORKED_KIND = "forked"

/**
 * An entry `{ author, requestId?, withdrawn }`: someone asked to interrupt the conversation; its run, if one worked, ends
 * interrupted. `requestId` is the id the client gave the interrupt, and `withdrawn` the people's inputs it withdrew.
 */
export const INTERRUPTED_KIND = "interrupted"

/** An entry `{ author }`: someone continued the conversation after a run that did not answer; a run starts after it. */
export const CONTINUED_KIND = "continued"

/** The target that names the server's own machine, the default. */
export const LOCAL_TARGET = "local"

/**
 * An entry `{ target, from, to, filesKept }`: the computer behind the conversation's target changed since sigma last
 * reached it, as the instance and files ids `from` and `to` say. `filesKept` when the files are the same: it restarted;
 * otherwise it was replaced. The model is told before its next request.
 */
export const TARGET_CHANGED_KIND = "target_changed"

/**
 * A view's document `{ wait?: { target, since } }`: the conversation's run waits for its target's hello, a connect that
 * began at `since` (ms since the epoch); `wait` is gone at the hello or the failure.
 */
export const REACHING_KIND = "reaching"

export const RunEnd = Schema.Struct({
  outcome: Outcome,
  message: Schema.optionalKey(Schema.String.annotate({ description: "Why the run ended without an answer." })),
  reason: Schema.optionalKey(EndReason),
  provider: Schema.optionalKey(
    Schema.String.annotate({ description: "With a reason: the provider the run answered with, to sign in again." }),
  ),
  answer: Schema.optionalKey(
    Schema.Int.annotate({ description: "The assistant entry that answered; absent when the run was cut after it." }),
  ),
}).annotate({ description: `The data of a ${RUN_END_KIND} entry, the last entry of every run.` })
export type RunEnd = typeof RunEnd.Type

export const View = Schema.Struct({
  conversation: Schema.Struct({
    id: Schema.Int,
    parent: Schema.optionalKey(
      Schema.Struct({ conversationId: Schema.Int, at: Schema.Int }).annotate({
        description: "The conversation this one was forked from, and the last entry it inherits.",
      }),
    ),
    owner: Schema.optionalKey(
      Schema.Struct({ conversationId: Schema.Int, taskId: Schema.Int }).annotate({
        description: "The task that created this conversation, and that task's conversation.",
      }),
    ),
  }),
  entries: Schema.Array(EntryRecord).annotate({ description: "A window over the transcript, oldest first." }),
  before: Schema.optionalKey(
    Schema.Int.annotate({
      description: "The entry just before the window; absent when the window starts the transcript.",
    }),
  ),
  docs: Schema.Record(Schema.String, Json).annotate({
    description:
      "agent, live, inbox, provider_session, usage, approvals, jobs, reaching and agents, by kind; live holds the run in flight, approvals the calls waiting for a person, jobs the conversation's jobs, reaching the target the run waits to reach, agents its workers.",
  }),
})
export type View = typeof View.Type

export const Window = Schema.Struct({
  from: Schema.optionalKey(
    Schema.Int.annotate({ description: "Start the window at this entry, such as the one after the last you hold." }),
  ),
  min: Schema.optionalKey(Schema.Int.annotate({ description: "The newest entries the window holds at least; 50." })),
  max: Schema.optionalKey(
    Schema.Int.annotate({ description: "Past this many, the oldest leave the window down to min; twice min." }),
  ),
})
export type Window = typeof Window.Type

export const ViewStart = Schema.TaggedStruct("view", { view: View })
export const ViewChange = Schema.TaggedStruct("change", {
  ops: Schema.Array(Json).annotate({
    description:
      'The operations one commit applied to the view, in order: ["r", value] replaces it, ["s", path, value] sets, ["d", path] deletes, ["a", path, text] appends text, ["t", path, length] truncates text, ["p", path, at, deleteCount, items] splices an array, ["m", path, permutation] reorders one.',
  }),
})
export const ViewItem = Schema.Union([ViewStart, ViewChange])
export type ViewItem = typeof ViewItem.Type

// Every error says what went wrong in its `message`, which JSON-RPC carries as the error's message; a client shows it
// as it is. The errors whose message follows from their fields write it themselves.

export class NoSuchApproval extends Schema.TaggedError<NoSuchApproval>()("NoSuchApproval", {
  approval: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly approval: string; readonly message?: string }) {
    super({ ...props, message: props.message ?? `no call waits on approval ${props.approval}` })
  }
}

/** The id a client chose cannot name a conversation: `message` says why. */
export class InvalidConversationId extends Schema.TaggedError<InvalidConversationId>()("InvalidConversationId", {
  message: Schema.String,
}) {}

/** The conversation's provider runs it inside its parent's run, so it takes input only through its parent. */
export class TakesNoInput extends Schema.TaggedError<TakesNoInput>()("TakesNoInput", {
  conversation: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly conversation: string; readonly message?: string }) {
    super({
      ...props,
      message:
        props.message ??
        `conversation ${props.conversation} is a subagent its parent's provider runs; it takes input only through its parent`,
    })
  }
}

/** The entry is not one the conversation's transcript holds. */
export class NoSuchEntry extends Schema.TaggedError<NoSuchEntry>()("NoSuchEntry", {
  entry: Schema.Int,
  message: Schema.String,
}) {
  constructor(props: { readonly entry: number; readonly message?: string }) {
    super({ ...props, message: props.message ?? `the conversation's transcript has no entry ${props.entry}` })
  }
}

export class NoSuchConversation extends Schema.TaggedError<NoSuchConversation>()("NoSuchConversation", {
  conversation: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly conversation: string; readonly message?: string }) {
    super({ ...props, message: props.message ?? `no conversation ${props.conversation}` })
  }
}

/** The conversation has no job of that id. */
export class NoSuchJob extends Schema.TaggedError<NoSuchJob>()("NoSuchJob", {
  conversation: Schema.String,
  job: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly conversation: string; readonly job: string; readonly message?: string }) {
    super({ ...props, message: props.message ?? `conversation ${props.conversation} has no job ${props.job}` })
  }
}

/** The job ended before the stop: `state` says how. */
export class JobEnded extends Schema.TaggedError<JobEnded>()("JobEnded", {
  job: Schema.String,
  state: Schema.Literals(["done", "failed", "stopped", "cut off"]),
  message: Schema.String,
}) {
  constructor(props: {
    readonly job: string
    readonly state: "done" | "failed" | "stopped" | "cut off"
    readonly message?: string
  }) {
    super({ ...props, message: props.message ?? `job ${props.job} already ended: ${props.state}` })
  }
}

/** Who runs the job stops its jobs only all at once, which an interrupt of the idle conversation does. */
export class CannotStopOneJob extends Schema.TaggedError<CannotStopOneJob>()("CannotStopOneJob", {
  job: Schema.String,
  by: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly job: string; readonly by: string; readonly message?: string }) {
    super({
      ...props,
      message:
        props.message ??
        `${props.by} cannot stop one job alone, only all of a conversation's jobs at once: interrupt the conversation while it is idle to stop them all`,
    })
  }
}

/** An attached image the server cannot decode or make fit the model's image limits; `message` says why. */
export class UnreadableImage extends Schema.TaggedError<UnreadableImage>()("UnreadableImage", {
  name: Schema.String,
  message: Schema.String,
}) {}

/** The window asked for is not one: `message` names the bound, its value and the rule. */
export class InvalidWindow extends Schema.TaggedError<InvalidWindow>()("InvalidWindow", {
  message: Schema.String,
}) {}

/** The client stopped reading; it watches again from the position it holds. */
export class FellBehind extends Schema.TaggedError<FellBehind>()("FellBehind", {
  limit: Schema.Int.annotate({
    description: "The changes a watch may hold unread before it is dropped; watch again from the position you hold.",
  }),
  message: Schema.String,
}) {
  constructor(props: { readonly limit: number; readonly message?: string }) {
    super({
      ...props,
      message:
        props.message ??
        `the watch held ${props.limit} changes unread, its limit, and was dropped; watch again from the position you hold`,
    })
  }
}

/** Starts a new, empty context, the transcript kept. Behind a working run it waits in the inbox and applies at the run's next step. */
/** The server opened its home read-only (`sigma serve --read-only`): it shows the home and changes nothing. */
export class ReadOnlyServer extends Schema.TaggedError<ReadOnlyServer>()("ReadOnlyServer", {
  message: Schema.String,
}) {}

export const Initialize = Rpc.make("initialize", {
  payload: { client: Schema.String, version: Schema.String, protocol: Schema.Int },
  success: Schema.Struct({
    version: Schema.String,
    protocol: Schema.Int,
    readOnly: Schema.Boolean.annotate({
      description: "The server shows its home and changes nothing: calls that would change it fail ReadOnlyServer.",
    }),
    pid: Schema.Int.annotate({ description: "The server's process ID, to end a server that does not stop." }),
  }),
})

export const Approvals = Schema.Literals(["ask", "auto"]).annotate({
  description: "`ask`: calls that change things wait for approval/resolve; `auto`: every call runs without asking.",
})
export type Approvals = typeof Approvals.Type

export class UnknownProvider extends Schema.TaggedError<UnknownProvider>()("UnknownProvider", {
  provider: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly provider: string; readonly message?: string }) {
    super({ ...props, message: props.message ?? `sigma has no provider named ${props.provider}` })
  }
}

export class CannotSignIn extends Schema.TaggedError<CannotSignIn>()("CannotSignIn", {
  provider: Schema.String,
  message: Schema.String,
}) {}

/** The provider has no program sigma can put on this machine, or sigma cannot remove its copy now. */
export class CannotInstall extends Schema.TaggedError<CannotInstall>()("CannotInstall", {
  provider: Schema.String,
  message: Schema.String,
}) {}

/** The effort is not a reasoning effort sigma knows; `efforts` lists those it does. */
export class UnknownEffort extends Schema.TaggedError<UnknownEffort>()("UnknownEffort", {
  effort: Schema.String,
  efforts: Schema.Array(Schema.String),
  message: Schema.String,
}) {
  constructor(props: { readonly effort: string; readonly efforts: ReadonlyArray<string>; readonly message?: string }) {
    super({
      ...props,
      message: props.message ?? `sigma knows no effort named ${props.effort}; it knows ${props.efforts.join(", ")}`,
    })
  }
}

/**
 * The target could not be reached: at start, nothing was created; at submit, of input that names a skill, nothing was
 * placed. `reason` is what its connector said.
 */
export class TargetUnavailable extends Schema.TaggedError<TargetUnavailable>()("TargetUnavailable", {
  target: Schema.String,
  reason: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly target: string; readonly reason: string; readonly message?: string }) {
    super({ ...props, message: props.message ?? `target ${props.target} unavailable: ${props.reason}` })
  }
}

export const ModelSelection = Schema.Struct({
  provider: Schema.String,
  model: Schema.optionalKey(
    Schema.String.annotate({ description: "Absent for the provider's own choice, as Claude Code makes it." }),
  ),
  effort: Schema.optionalKey(Schema.String.annotate({ description: "Absent for the model's own default." })),
})
export type ModelSelection = typeof ModelSelection.Type

/** A name an MCP server can be registered and listed by: letters, digits, `-` and `_`, as tool names allow. */
export const McpServerName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)).annotate({
  description:
    "Letters, digits, - and _; not sigma, which names sigma's own tools. Its tools are named mcp__<name>__<tool>.",
})

/** An MCP server a conversation uses, by the name a client registers it with. */
export const McpServerRef = Schema.Struct({
  name: McpServerName,
  description: Schema.String.annotate({ description: "One line that says what the server is for." }),
})
export type McpServerRef = typeof McpServerRef.Type

/**
 * An entry `{ server, reason }`, after a conversation's first: an MCP server it started with did not list its tools
 * then, as `reason` says, so it offers the conversation none, for its whole life.
 */
export const MCP_UNLISTED_KIND = "mcp_unlisted"

/** The name sigma's own tools are served under, which no MCP server can take. */
export const OWN_MCP_SERVER = "sigma"

/** An MCP server's registration or listing was refused: the message names the server and why. */
export class InvalidMcpServer extends Schema.TaggedError<InvalidMcpServer>()("InvalidMcpServer", {
  name: Schema.String,
  message: Schema.String,
}) {}

export const RegisterMcpServer = Rpc.make("mcp/register", {
  payload: {
    name: McpServerName,
    url: Schema.String.annotate({ description: "Its Streamable HTTP endpoint, http or https." }),
    headers: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String).annotate({
        description:
          "Sent on every request to it. Kept in the server's memory only: never stored, logged or shown to a client.",
      }),
    ),
  },
  success: Schema.Struct({ name: Schema.String }).annotate({
    description:
      "Once, when it is registered. The registration lasts while the stream does: ending the stream, or the connection, removes it. A later registration of the same name stands in for it while both last.",
  }),
  error: InvalidMcpServer,
  stream: true,
})

export const StartConversation = Rpc.make("conversation/start", {
  payload: {
    cwd: Schema.String.annotate({ description: "The directory the conversation works in, a path on its target." }),
    target: Schema.optionalKey(
      Schema.String.annotate({
        description: `The computer its tools act on, as the home's target_connector names it. Absent: ${LOCAL_TARGET}, the server's own machine. Fixed for the conversation, its forks and its subagents; an id that names a conversation keeps that one's.`,
      }),
    ),
    id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The id to name it by, chosen by the client; not all digits. Starting with an id that names a conversation, a chosen one or its number, answers with that one by the id other calls name it by, and changes nothing.",
      }),
    ),
    approvals: Schema.optionalKey(Approvals.annotate({ description: "Default ask." })),
    provider: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Absent for the default: the project's default_model, the home's, the model chosen last, else the preferred provider.",
      }),
    ),
    model: Schema.optionalKey(
      Schema.String.annotate({ description: "Without a provider, it goes to the default model's provider." }),
    ),
    effort: Schema.optionalKey(Schema.String),
    instructions: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Instructions the model follows in this conversation, beside its own. They are fixed for the conversation's life, and its subagents start from them.",
      }),
    ),
    mcpServers: Schema.optionalKey(
      Schema.Array(McpServerRef).annotate({
        description: `The MCP servers whose tools it is offered, each by the name a client registers it with (mcp/register). Sigma lists each one's tools now, and they are fixed for the conversation's life; its forks and subagents use them too. A server that does not list now, such as a name no client registers, offers no tools, and a ${"mcp_unlisted"} entry says why. A call of a server no client registers later is refused.`,
      }),
    ),
    author: Author.annotate({
      description: `Who started it; a new conversation's first entry, ${STARTED_KIND}, names them. An id that names a conversation records nothing.`,
    }),
  },
  success: Schema.Struct({
    conversation: ConversationId,
    model: ModelSelection.annotate({
      description:
        "The model it runs, defaults applied, with the provider's default model when none was named; for an id that names one, that conversation's.",
    }),
  }),
  error: Schema.Union([
    ReadOnlyServer,
    InvalidConversationId,
    UnknownProvider,
    UnknownEffort,
    TargetUnavailable,
    InvalidMcpServer,
  ]),
})

/** An image a person attaches to their input. */
export const Image = Schema.Struct({
  name: Schema.String.annotate({ description: "What the transcript calls it, such as its file name." }),
  data: Schema.String.annotate({ description: "The file's bytes, base64." }),
  mimeType: Schema.String.annotate({ description: "image/png, image/jpeg, image/gif, image/webp or image/bmp." }),
})
export type Image = typeof Image.Type

export const Submit = Rpc.make("conversation/submit", {
  payload: {
    conversation: ConversationId,
    requestId: Schema.String.annotate({
      description: `Submitting again with the same id is answered once. The ${INPUT_KIND} entry that places the input keeps it in its data, or its ${WITHDRAWN_KIND} entry when it is withdrawn before it runs.`,
    }),
    author: Author.annotate({
      description: `Who wrote it; the input is placed as an ${INPUT_KIND} entry naming them, and waits in the inbox with them.`,
    }),
    text: Schema.String,
    images: Schema.optionalKey(
      Schema.Array(Image).annotate({
        description:
          "Placed after the text, each prepared to fit the model's image limits (resized or converted); the entry's data names them.",
      }),
    ),
    steer: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Reach the run in flight at its next step instead of waiting for it to end; idle, it starts a run.",
      }),
    ),
  },
  success: Schema.Struct({ submission: Schema.Int }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, TakesNoInput, UnreadableImage, TargetUnavailable]),
})

export const Watch = Rpc.make("conversation/watch", {
  payload: { conversation: ConversationId, window: Schema.optionalKey(Window) },
  success: ViewItem.annotate({ description: "The view through the window, then each commit's changes to it." }),
  error: Schema.Union([NoSuchConversation, InvalidWindow, FellBehind]),
  stream: true,
})

/** A person's input an interrupt withdrew while it waited. */
export const WithdrawnPrompt = Schema.Struct({
  submission: Schema.Int.annotate({ description: "Its id in the view's inbox `items`, as it waited there." }),
  requestId: Schema.String.annotate({
    description: `The id it was submitted with; its ${WITHDRAWN_KIND} entry names it.`,
  }),
  author: Author.annotate({ description: "Who wrote it." }),
  text: Schema.String.annotate({
    description: "What it said, as written; its images and the skills it named are not here.",
  }),
})
export type WithdrawnPrompt = typeof WithdrawnPrompt.Type

export const Interrupt = Rpc.make("conversation/interrupt", {
  payload: {
    conversation: ConversationId.annotate({ description: "Stops its run; what was said stays." }),
    author: Author.annotate({ description: `Who interrupted it; an ${INTERRUPTED_KIND} entry names them.` }),
    requestId: Schema.optionalKey(
      Schema.String.annotate({
        description: `The client's id for this interrupt. Its ${INTERRUPTED_KIND} entry and timeline row name it with what it withdrew, so a client that lost the answer still finds them.`,
      }),
    ),
  },
  success: Schema.Struct({
    withdrawn: Schema.Array(WithdrawnPrompt).annotate({
      description:
        "The people's inputs waiting in the conversation's inbox that this interrupt withdrew, oldest first, from the same commit that withdrew them: an input a run took in before it, or any that arrive while the run stops, is not listed.",
    }),
  }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation]),
})

export const Background = Rpc.make("conversation/background", {
  payload: {
    conversation: ConversationId.annotate({
      description:
        "Its run goes on: each call that holds it and can be moved becomes a job, its work unbroken, and gets a result that says who moved it. The job's end comes back as a report.",
    }),
    call: Schema.optionalKey(
      Schema.String.annotate({
        description: "Moves only this call, by the id its call row has; without it, every call that holds the run.",
      }),
    ),
    author: Author.annotate({ description: "Who moved it; the result of each moved call names them." }),
  },
  success: Schema.Struct({
    moved: Schema.Array(
      Schema.Struct({
        call: Schema.String,
        job: Schema.String.annotate({ description: "The job it became, as TimelineState.jobs lists it." }),
      }),
    ).annotate({
      description:
        "The calls that became jobs. Each job was committed before this answer, and before its call's result. None for an idle conversation.",
    }),
    held: Schema.Array(
      Schema.Struct({
        call: Schema.String,
        reason: Schema.String.annotate({ description: "Why it stayed, for a person to read." }),
      }),
    ).annotate({
      description:
        "The calls that still hold the run, such as a code mode script, a call that has not started, or a call of a harness that cannot move one.",
    }),
  }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation]),
})

export const StopJob = Rpc.make("job/stop", {
  payload: {
    conversation: ConversationId,
    job: Schema.String.annotate({
      description: `The id of one of its jobs, as TimelineState.jobs lists it. Its record says stopped, and its report joins the transcript: a working run takes it at its next step, and an idle conversation starts no run for it. A worker's job has no record and no report: its run ends interrupted, as when stop_worker stops it, the inputs waiting in the worker's inbox are withdrawn, and its parent is told nothing.`,
    }),
    author: Author.annotate({
      description: `Who stopped it; the job's report names them, or for a worker's job an ${INTERRUPTED_KIND} entry in the worker's own conversation, which lists the inputs it withdrew.`,
    }),
  },
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, NoSuchJob, JobEnded, CannotStopOneJob]),
})

export const ResolveApproval = Rpc.make("approval/resolve", {
  payload: {
    conversation: ConversationId,
    approval: Schema.String.annotate({
      description: "A key of the view's approvals `requests`: the call's tool task.",
    }),
    author: Author.annotate({ description: "Who answers; the transcript names them." }),
    allow: Schema.Boolean,
  },
  success: Schema.Struct({
    accepted: Schema.Boolean.annotate({
      description: "False when another answer came first, or the call is no longer waiting: the first answer counts.",
    }),
  }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, NoSuchApproval]),
})

export const Lineage = Schema.Struct({
  parent: ConversationId,
  root: ConversationId.annotate({
    description:
      "The root of this conversation's tree: the worker itself for a worker, or the nearest worker or conversation people started for a subagent.",
  }),
  call: Schema.String.annotate({ description: "The parent's call that started it." }),
  title: Schema.String,
  task: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Its worker path, such as /root/explore, which agents address it by. Present on a worker, which starts a tree of its own and takes direct input; absent on a subagent its parent's harness runs inside its parent's tree.",
    }),
  ),
  agentType: Schema.optionalKey(Schema.String),
}).annotate({ description: "Where a worker or subagent comes from." })
export type Lineage = typeof Lineage.Type

export const ConversationInfo = Schema.Struct({
  id: ConversationId,
  number: Schema.Int.annotate({
    description:
      "The kernel's number for it, by which a view's parent and the task graph name it; the same as id when its client chose none.",
  }),
  title: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What a person knows it by: a subagent's title, or else the first line of its first prompt. Absent before its first prompt.",
    }),
  ),
  fork: Schema.optionalKey(
    Schema.Struct({
      of: ConversationId,
      at: Schema.Int.annotate({ description: "The last entry it inherits." }),
    }).annotate({ description: "The conversation it was forked from." }),
  ),
  cwd: Schema.String.annotate({ description: "A path on its target." }),
  target: Schema.String.annotate({
    description: `The computer its tools act on; ${LOCAL_TARGET} for the server's own.`,
  }),
  model: ModelSelection,
  approvals: Approvals,
  lineage: Schema.optionalKey(Lineage),
  instructions: Schema.optionalKey(
    Schema.String.annotate({
      description: "What the client that started it asked the model to follow, beside its own.",
    }),
  ),
  mcpServers: Schema.optionalKey(
    Schema.Array(McpServerRef).annotate({ description: "The MCP servers it uses, as it started with them." }),
  ),
  ended: Schema.optionalKey(
    Schema.Struct({
      outcome: Outcome,
      message: Schema.optionalKey(Schema.String.annotate({ description: "Why the run ended without an answer." })),
      said: Schema.optionalKey(
        Schema.String.annotate({ description: "The last message the model wrote in the conversation." }),
      ),
    }).annotate({ description: "How the conversation's last run ended." }),
  ),
})
export type ConversationInfo = typeof ConversationInfo.Type

export const ListConversations = Rpc.make("conversation/list", {
  success: Schema.Array(ConversationInfo).annotate({
    description: "Every conversation, subagents included, oldest first.",
  }),
})

export const SelectModel = Rpc.make("conversation/select_model", {
  payload: {
    conversation: ConversationId,
    author: Author.annotate({ description: "Who switched it; the transcript names them." }),
    selection: ModelSelection,
  },
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, UnknownProvider, UnknownEffort, TakesNoInput]),
})

export const Skill = Schema.Struct({ name: Schema.String, description: Schema.String, path: Schema.String })
export type Skill = typeof Skill.Type

export const AttachedSkill = Schema.Struct({ name: Schema.String, path: Schema.String, text: Schema.String }).annotate({
  description: "A skill's SKILL.md as it was when the input named it.",
})
export type AttachedSkill = typeof AttachedSkill.Type

export const ListSkills = Rpc.make("skills/list", {
  payload: { conversation: ConversationId },
  success: Schema.Array(Skill).annotate({
    description: `The skills input to this conversation can name with /name or $name, which then carries them as \`skills\` in its ${INPUT_KIND} entry's data. Empty when its provider expands skills itself.`,
  }),
  error: NoSuchConversation,
})

export const Entries = Rpc.make("conversation/entries", {
  payload: {
    conversation: ConversationId,
    from: Schema.optionalKey(Schema.Int.annotate({ description: "The oldest entry to include." })),
    to: Schema.optionalKey(Schema.Int.annotate({ description: "The newest entry to include." })),
    order: Schema.optionalKey(
      Schema.Literals(["ascending", "descending"]).annotate({ description: "Default descending: newest first." }),
    ),
    limit: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: "The most entries one page holds.",
    }),
    cursor: Schema.optionalKey(Json.annotate({ description: "The `next` of the page before, to read on from it." })),
  },
  success: Schema.Struct({
    entries: Schema.Array(EntryRecord).annotate({
      description: "Every entry of the transcript in the range, forks' inherited ones included.",
    }),
    next: Schema.optionalKey(Json.annotate({ description: "Present when more entries follow; pass it as `cursor`." })),
  }),
  error: NoSuchConversation,
})

export const ReadContext = Rpc.make("conversation/context", {
  payload: {
    conversation: ConversationId,
    at: Schema.optionalKey(
      Schema.Int.annotate({ description: "Cut the context off after this entry; absent for the context now." }),
    ),
  },
  success: Schema.Struct({
    messages: Schema.Array(Json).annotate({ description: "What the model is sent: the messages of its next request." }),
    entries: Schema.Array(Schema.Int).annotate({
      description: "The entries the context is made of, oldest first: since the last reset or compaction.",
    }),
  }),
  error: Schema.Union([NoSuchConversation, NoSuchEntry]),
})

export const TreeStatus = Schema.TaggedStruct("tree", {
  conversation: ConversationId.annotate({
    description: "A conversation people started, or a worker; its tree is it and its subagents.",
  }),
  seq: Schema.Int.annotate({
    description:
      "The commit the tree's status changed at; 0 for a tree that was already busy when the server started, before any change.",
  }),
  status: Schema.Literals(["idle", "working", "waiting"]).annotate({
    description: "waiting when a conversation in the tree waits on a person, working when one runs, idle otherwise.",
  }),
  ended: Schema.optionalKey(
    Schema.Struct({
      outcome: Outcome,
      message: Schema.optionalKey(Schema.String.annotate({ description: "Why the run ended without an answer." })),
      said: Schema.optionalKey(
        Schema.String.annotate({ description: "The last message the model wrote in the conversation." }),
      ),
    }).annotate({ description: "The run of the conversation itself ended at seq." }),
  ),
})
export type TreeStatus = typeof TreeStatus.Type

export const Shown = Schema.Struct({
  author: Author.annotate({ description: "The author the client that shows it named in client/shows." }),
  conversation: ConversationId,
})
export type Shown = typeof Shown.Type

export const TreeShown = Schema.TaggedStruct("shown", Shown.fields).annotate({
  description:
    "A client now shows this conversation, as it said with client/shows. It is not a commit, so it has no seq.",
})

export const TreeSnapshot = Schema.TaggedStruct("trees", {
  seq: Schema.Int.annotate({
    description:
      "The last commit this server published before the watch began; 0 when it has published none since it started. Every later item has a greater seq.",
  }),
  trees: Schema.Array(TreeStatus).annotate({ description: "Every tree that is not idle; the rest are idle." }),
  shown: Schema.Array(Shown).annotate({
    description: "What each client shows now, as client/shows said, oldest first: one entry per client/shows stream.",
  }),
})

export const TreeItem = Schema.Union([TreeSnapshot, TreeStatus, TreeShown])
export type TreeItem = typeof TreeItem.Type

export const WatchStatus = Rpc.make("status/watch", {
  success: TreeItem.annotate({
    description:
      "The status of every tree and what each client shows, then each commit that changes a tree's status or ends the run of its root, and each conversation a client starts to show.",
  }),
  error: FellBehind,
  stream: true,
})

export const Shows = Rpc.make("client/shows", {
  payload: {
    conversation: ConversationId,
    author: Author.annotate({ description: "Who shows it: the author the client writes as." }),
  },
  success: Schema.Struct({ conversation: ConversationId }).annotate({
    description:
      "Once, when status/watch has reported it, with the id every other call names the conversation by. It lasts while the stream does: ending the stream, or the connection, removes it. A client calls this after it opens a conversation and again after each reconnect, so a watcher of status/watch knows what that client shows.",
  }),
  error: NoSuchConversation,
  stream: true,
})

export const StopServer = Rpc.make("server/stop")

export const AuthMethod = Schema.Literals(["browser", "terminal", "paste_code"]).annotate({
  description:
    "browser: a browser signs in and calls back to the server's machine, or a person pastes the address a browser elsewhere ended on. terminal: the provider's own sign-in command runs in a terminal on the server's machine. paste_code: a browser anywhere signs in, and a person pastes back the code it shows.",
})
export type AuthMethod = typeof AuthMethod.Type

export const ProviderHealth = Schema.Struct({
  status: Schema.Literals(["ready", "signed_out", "unavailable", "not_installed"]).annotate({
    description: "not_installed: the provider's program is not on the server's machine.",
  }),
  canInstall: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether install/start can put the provider's program on the server's machine: only while it is not_installed. A server from before it was listed leaves it out.",
    }),
  ),
  version: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String.annotate({ description: "Who it is signed in as, and on what plan." })),
  message: Schema.optionalKey(Schema.String.annotate({ description: "Why it is not ready, or what to do about it." })),
  checkedAt: Schema.Int,
})
export type ProviderHealth = typeof ProviderHealth.Type

export const ProviderSnapshot = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What people see it called, such as Claude, ChatGPT or agy: the name the home's config gives it, else its driver's. A server from before protocol 6 leaves it out.",
    }),
  ),
  driver: Schema.String.annotate({ description: "Its kind: claude, openai, agy or script." }),
  signIn: Schema.Array(AuthMethod).annotate({ description: "The ways to sign in, the first one preferred." }),
  health: ProviderHealth,
  ephemeral: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether it answers an ephemeral run (`ephemeral/run`). A server from before it was listed leaves it out.",
    }),
  ),
})
export type ProviderSnapshot = typeof ProviderSnapshot.Type

export const ModelInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  efforts: Schema.Array(Schema.String).annotate({ description: "The reasoning efforts it takes, least first." }),
  defaultEffort: Schema.optionalKey(Schema.String),
  contextWindow: Schema.optionalKey(Schema.Int),
})
export type ModelInfo = typeof ModelInfo.Type

export const ProviderModels = Schema.Struct({
  provider: Schema.String,
  defaultModel: Schema.optionalKey(
    Schema.String.annotate({ description: "What a selection naming no model gets; absent when the provider picks." }),
  ),
  models: Schema.Array(ModelInfo).annotate({ description: "Best first." }),
})
export type ProviderModels = typeof ProviderModels.Type

export const AuthPhase = Schema.Literals([
  "starting",
  "waiting",
  "verifying",
  "succeeded",
  "failed",
  "cancelled",
  "signed_out",
])
export type AuthPhase = typeof AuthPhase.Type

export const authEnded = (phase: AuthPhase) => phase !== "starting" && phase !== "waiting" && phase !== "verifying"

export const AuthInteraction = Schema.Union([
  Schema.TaggedStruct("browser", { url: Schema.String }).annotate({
    description:
      "Open url and sign in. A browser on another machine can't call back: answer with the address it ends on.",
  }),
  Schema.TaggedStruct("terminal", {
    command: Schema.Array(Schema.String),
    env: Schema.Record(Schema.String, Schema.String),
  }).annotate({
    description: "Run command with env in a terminal on the server's machine, then answer terminal_exited.",
  }),
  Schema.TaggedStruct("paste_code", { url: Schema.String }).annotate({
    description: "Open url in any browser and sign in, then answer code with what the page shows.",
  }),
])
export type AuthInteraction = typeof AuthInteraction.Type

export const AuthState = Schema.Struct({
  provider: Schema.String,
  flow: Schema.String,
  phase: AuthPhase,
  interaction: Schema.optionalKey(AuthInteraction.annotate({ description: "What a person must do while it waits." })),
  message: Schema.optionalKey(Schema.String.annotate({ description: "Who it signed in as, or why it failed." })),
}).annotate({
  description: "One sign-in, or a sign-out, as every connection sees it. A provider has at most one sign-in at a time.",
})
export type AuthState = typeof AuthState.Type

export const AuthResponse = Schema.Union([
  Schema.TaggedStruct("callback", { url: Schema.String }),
  Schema.TaggedStruct("terminal_exited", { success: Schema.Boolean }),
  Schema.TaggedStruct("code", { text: Schema.String }).annotate({
    description: "What a person pasted for a paste_code sign-in: the code, or the address the browser ended on.",
  }),
])
export type AuthResponse = typeof AuthResponse.Type

export const ListProviders = Rpc.make("providers/list", {
  payload: { refresh: Schema.optionalKey(Schema.Boolean) },
  success: Schema.Array(ProviderSnapshot),
})

export const ListModels = Rpc.make("models/list", {
  payload: { refresh: Schema.optionalKey(Schema.Boolean) },
  success: Schema.Array(ProviderModels),
})

export const StartAuth = Rpc.make("auth/start", {
  payload: { provider: Schema.String, method: Schema.optionalKey(AuthMethod) },
  success: AuthState.annotate({
    description:
      "The sign-in; the one already running for this provider, if any. It lasts while a connection that called auth/start for it is open, and ends cancelled once they have all closed.",
  }),
  error: Schema.Union([ReadOnlyServer, UnknownProvider, CannotSignIn]),
})

export const RespondAuth = Rpc.make("auth/respond", {
  payload: { provider: Schema.String, flow: Schema.String, response: AuthResponse },
  success: Schema.Struct({
    accepted: Schema.Boolean,
    message: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Why the sign-in did not take the answer, when it says, such as an address from another sign-in: for the person.",
      }),
    ),
  }),
})

export const CancelAuth = Rpc.make("auth/cancel", {
  payload: { provider: Schema.String, flow: Schema.String },
  success: Schema.Struct({ accepted: Schema.Boolean }),
})

export const Logout = Rpc.make("auth/logout", {
  payload: { provider: Schema.String },
  success: ProviderSnapshot,
  error: Schema.Union([ReadOnlyServer, UnknownProvider, CannotSignIn]),
})

export const WatchAuth = Rpc.make("auth/watch", {
  success: AuthState.annotate({ description: "The last state of each provider's sign-in, then every change." }),
  stream: true,
})

export const InstallPhase = Schema.Literals(["downloading", "verifying", "succeeded", "failed", "cancelled"])
export type InstallPhase = typeof InstallPhase.Type

export const installEnded = (phase: InstallPhase) => phase !== "downloading" && phase !== "verifying"

export const InstallState = Schema.Struct({
  provider: Schema.String,
  install: Schema.String.annotate({
    description: "This install's id: each install/start that begins one names it anew.",
  }),
  phase: InstallPhase,
  fraction: Schema.optionalKey(
    Schema.Number.annotate({ description: "How much of the download has arrived, 0 to 1, while it downloads." }),
  ),
  message: Schema.optionalKey(Schema.String.annotate({ description: "What it installed, or why it failed." })),
}).annotate({
  description:
    "One install of a provider's program, as every connection sees it. A provider has at most one install at a time.",
})
export type InstallState = typeof InstallState.Type

export const StartInstall = Rpc.make("install/start", {
  payload: { provider: Schema.String },
  success: InstallState.annotate({
    description:
      "The install; the one already running for this provider, if any. Over a program already there it succeeds without a download.",
  }),
  error: Schema.Union([ReadOnlyServer, UnknownProvider, CannotInstall]),
})

export const CancelInstall = Rpc.make("install/cancel", {
  payload: { provider: Schema.String },
  success: Schema.Struct({
    accepted: Schema.Boolean.annotate({
      description: "False when no download was running for the provider: once an install verifies, it runs to its end.",
    }),
  }),
})

export const WatchInstall = Rpc.make("install/watch", {
  success: InstallState.annotate({
    description:
      "The last state of each provider's install, then every change. It says how installs went; whether the program is there now is the provider's health.",
  }),
  stream: true,
})

/** The conversation is working, and the call takes an idle one. */
export class ConversationBusy extends Schema.TaggedError<ConversationBusy>()("ConversationBusy", {
  conversation: Schema.String,
  message: Schema.String,
}) {
  constructor(props: { readonly conversation: string; readonly message?: string }) {
    super({
      ...props,
      message:
        props.message ?? `conversation ${props.conversation} is working; wait for its run to end, or interrupt it`,
    })
  }
}

/** `conversation/continue` has nothing to go on with: no run has ended, or the last one answered. */
export class NothingToContinue extends Schema.TaggedError<NothingToContinue>()("NothingToContinue", {
  message: Schema.String,
}) {}

export class NoSuchSubmission extends Schema.TaggedError<NoSuchSubmission>()("NoSuchSubmission", {
  submission: Schema.Int,
  message: Schema.String,
}) {
  constructor(props: { readonly submission: number; readonly message?: string }) {
    super({ ...props, message: props.message ?? `the conversation has no submission ${props.submission}` })
  }
}

/** A person started a new context: an entry of this kind, `{ author }`, whose `model` carries the handoff, if any. */
export const RESET_KIND = "reset"

/**
 * A summary that replaced earlier context: an entry of this kind, whose `data.reason` says what started it, and whose
 * `data.author` names who asked for a manual one.
 */
export const COMPACTION_KIND = "compaction"

/** An entry `{ author, maxTurns }`: someone changed the conversation's turn limit; null removes it. */
export const CONFIGURED_KIND = "configured"

export const Fork = Rpc.make("conversation/fork", {
  payload: {
    conversation: ConversationId,
    at: Schema.Int.annotate({ description: "The last entry the fork inherits; the fork goes on from it." }),
    id: Schema.optionalKey(
      Schema.String.annotate({ description: "The id to name the fork by, as conversation/start takes one." }),
    ),
    author: Author.annotate({
      description: `Who forked it; the fork's first entry of its own, ${FORKED_KIND}, names them.`,
    }),
  },
  success: Schema.Struct({
    conversation: ConversationId.annotate({
      description: "The fork: a conversation of its own, on the same model, settings and approvals.",
    }),
  }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, NoSuchEntry, InvalidConversationId, TakesNoInput]),
})

/**
 * Starts a new, empty context, the transcript kept. Behind a working run it waits in the inbox and applies at the run's
 * next step.
 */
export const Reset = Rpc.make("conversation/reset", {
  payload: {
    conversation: ConversationId,
    author: Author.annotate({ description: `Who reset it; its ${RESET_KIND} entry names them.` }),
    handoff: Schema.optionalKey(
      Schema.String.annotate({ description: "The first message of the new context, such as a brief of the work." }),
    ),
  },
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, TakesNoInput]),
})

/**
 * Summarizes the context now; its compaction entry replaces what it summarized. On a model sigma runs, live's
 * `compactions` shows it running and `compactionFailure` why one failed. A provider that runs its own loop, such as
 * Claude Code, compacts in a run: the conversation gets the input `/compact [instructions]` from `author`, queued
 * behind a run in flight.
 */
export const Compact = Rpc.make("conversation/compact", {
  payload: {
    conversation: ConversationId,
    author: Author.annotate({
      description: `Who asked; the ${COMPACTION_KIND} entry names them, or the \`/compact\` input of a provider that compacts in a run.`,
    }),
    instructions: Schema.optionalKey(
      Schema.String.annotate({ description: "What the summary should keep, beside what it always keeps." }),
    ),
  },
  success: Schema.Struct({
    outcome: Schema.Literals(["compacted", "nothing_to_compact", "failed", "stopped"]).annotate({
      description:
        "compacted: its compaction entry is placed, at once or, behind a run in flight, at the run's next step or after it. nothing_to_compact: there was not enough context to summarize. stopped: interrupted or withdrawn before it ended.",
    }),
    message: Schema.optionalKey(Schema.String.annotate({ description: "Why it failed." })),
  }).annotate({ description: "How the compaction ended; the call answers once it has." }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, TakesNoInput]),
})

/** Starts a run with no new input after one that did not answer: it failed, was interrupted or hit a limit. */
export const Continue = Rpc.make("conversation/continue", {
  payload: {
    conversation: ConversationId,
    author: Author.annotate({ description: `Who continued it; a ${CONTINUED_KIND} entry names them.` }),
  },
  success: Schema.Struct({ submission: Schema.Int }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, TakesNoInput, ConversationBusy, NothingToContinue]),
})

export const Withdraw = Rpc.make("submission/withdraw", {
  payload: {
    conversation: ConversationId,
    submission: Schema.Int.annotate({ description: "An `id` of the view's inbox `items`." }),
    author: Author.annotate({ description: `Who withdrew it; its ${WITHDRAWN_KIND} entry names them.` }),
  },
  success: Schema.Struct({
    result: Schema.Literals(["withdrawn", "already_placed", "settled"]).annotate({
      description: "already_placed: the run took it in already; settled: its run ended.",
    }),
  }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, NoSuchSubmission]),
})

/** Changes what a person's input says or how it reaches the run while it waits, without moving it in the queue. */
export const Update = Rpc.make("submission/update", {
  payload: {
    conversation: ConversationId,
    submission: Schema.Int.annotate({ description: "An `id` of the view's inbox `items`, a person's input." }),
    author: Author.annotate({
      description: `Who changed it; the ${INPUT_KIND} entry it is placed as names them as \`editedBy\`. It keeps the author who wrote it; after several edits only the last editor is named.`,
    }),
    text: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "What it says now, in place of its text; its images stay, and the skills it names are read again. Omitted, the text stays.",
      }),
    ),
    steer: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "True: it reaches the run at its next step, as submit's `steer`. False: it waits for the run to end. Omitted, the mode stays.",
      }),
    ),
  },
  success: Schema.Struct({
    result: Schema.Literals(["updated", "already_placed", "settled"]).annotate({
      description:
        "updated: it keeps its id, its requestId and its place in the queue. already_placed: the run took it in already; settled: its run ended. Neither changes.",
    }),
  }),
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, NoSuchSubmission, TargetUnavailable]),
})

/** Changes the conversation's turn limit from its next model request on. */
export const Configure = Rpc.make("conversation/configure", {
  payload: {
    conversation: ConversationId,
    author: Author.annotate({ description: `Who changed it; its ${CONFIGURED_KIND} entry names them.` }),
    maxTurns: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
      description:
        "The tool rounds one run may take before it ends failed, naming the limit; null for no limit, the default.",
    }),
  },
  error: Schema.Union([ReadOnlyServer, NoSuchConversation, TakesNoInput]),
})

export const UsageTotals = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  totalTokens: Schema.Number,
  cost: Schema.Struct({
    input: Schema.Number,
    output: Schema.Number,
    cacheRead: Schema.Number,
    cacheWrite: Schema.Number,
    total: Schema.Number.annotate({ description: "An estimate in US dollars; 0 on a subscription." }),
  }),
}).annotate({ description: "Tokens spent, as the providers reported them." })

export const Usage = Schema.Struct({
  models: Schema.Record(Schema.String, UsageTotals).annotate({
    description: "By `provider/model`: the answers and summaries each model made.",
  }),
  tools: Schema.Record(Schema.String, UsageTotals).annotate({
    description: "By tool name: what tools that call models spent, such as a summary a tool asked for.",
  }),
}).annotate({ description: "The same ledger as the view's usage document." })

export const GetUsage = Rpc.make("usage/get", {
  payload: {
    conversation: Schema.optionalKey(
      ConversationId.annotate({
        description: "One conversation's own spend; absent for every conversation's, summed.",
      }),
    ),
  },
  success: Usage,
  error: NoSuchConversation,
})

/** An ephemeral run did not answer: its provider failed or cannot run one, or the answer did not match its schema. */
export class EphemeralFailed extends Schema.TaggedError<EphemeralFailed>()("EphemeralFailed", {
  message: Schema.String,
}) {}

export const RunEphemeral = Rpc.make("ephemeral/run", {
  payload: {
    prompt: Schema.String,
    system: Schema.optionalKey(
      Schema.String.annotate({ description: "The whole system prompt, in place of the provider's own." }),
    ),
    schema: Schema.optionalKey(
      Json.annotate({
        description:
          "A JSON Schema the answer must match, written for strict structured output: every property required, additionalProperties false.",
      }),
    ),
    provider: Schema.optionalKey(Schema.String.annotate({ description: "Absent for the home's default provider." })),
    model: Schema.optionalKey(Schema.String.annotate({ description: "Absent for the provider's default model." })),
    effort: Schema.optionalKey(Schema.String),
    maxTurns: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description:
          "The most turns the provider may take; absent for its own limit. A ChatGPT answer is always one turn.",
      }),
    ),
  },
  success: Schema.Struct({
    text: Schema.String,
    output: Schema.optionalKey(Json.annotate({ description: "With a schema: the answer, a value that matches it." })),
    provider: Schema.String,
    model: Schema.String.annotate({ description: "The model that answered, as its provider names it." }),
    turns: Schema.Int.annotate({ description: "The turns the provider took, as it counts them." }),
    usage: UsageTotals,
  }).annotate({ description: "The answer. Nothing of the run is kept: no conversation, no usage." }),
  error: Schema.Union([ReadOnlyServer, UnknownProvider, UnknownEffort, EphemeralFailed]),
})

export const TaskGraphStart = Schema.TaggedStruct("graph", {
  graph: Schema.Struct({
    tasks: Schema.Record(Schema.String, Json).annotate({
      description:
        "Every live task by id: its kind, conversationId, owner task, state (status, phase, the tasks it waits on), blocked reason, and the conversations it owns.",
    }),
  }),
})
export const TaskGraphChange = Schema.TaggedStruct("change", {
  ops: Schema.Array(Json).annotate({ description: "The operations one commit applied to the graph, as a view's." }),
})
export const TaskGraphItem = Schema.Union([TaskGraphStart, TaskGraphChange])
export type TaskGraphItem = typeof TaskGraphItem.Type

export const WatchTasks = Rpc.make("tasks/watch", {
  success: TaskGraphItem.annotate({ description: "The graph of the home's live work, then each commit's changes." }),
  error: FellBehind,
  stream: true,
})

// The timeline: a conversation as the rows a client draws, made by the server from the same commits a view shows. A
// client of it needs no entry kinds, no model message shapes and no harness's tool names.

export const ToolKind = Schema.Literals([
  "read",
  "edit",
  "execute",
  "search",
  "fetch",
  "agent",
  "plan",
  "other",
]).annotate({
  description:
    "What a call does, whichever harness named its tool: read a file, change one, run a command, search files, reach the web, run another agent, keep a plan; other for the rest.",
})
export type ToolKind = typeof ToolKind.Type

export const CallStatus = Schema.Literals(["running", "waiting", "done", "failed", "denied", "interrupted"]).annotate({
  description:
    "waiting: it waits for approval/resolve. denied: a person refused it. interrupted: its run ended before it answered.",
})
export type CallStatus = typeof CallStatus.Type

export const CallDiff = Schema.Struct({
  added: Schema.Int,
  removed: Schema.Int,
  patch: Schema.String.annotate({
    description: "The change as unified diff lines, each starting with a space, + or -; at most 200 lines.",
  }),
  truncated: Schema.optionalKey(Schema.Literal(true)),
})
export type CallDiff = typeof CallDiff.Type

export const CallOutput = Schema.Struct({
  text: Schema.String.annotate({
    description:
      "A command's last lines or another call's first, at most 4096 characters. While the call runs it grows by appends.",
  }),
  truncated: Schema.optionalKey(
    Schema.Literal(true).annotate({ description: "The whole is in the call's result entry: conversation/entries." }),
  ),
})
export type CallOutput = typeof CallOutput.Type

const rowId = Schema.String.annotate({
  description:
    "Names the row in timeline/rows. A row that is still being written keeps its place when it is committed, and its id changes once then.",
})

export const UserRow = Schema.TaggedStruct("user", {
  id: rowId,
  entry: Schema.Int.annotate({ description: "Its entry, which conversation/fork can fork before." }),
  author: Schema.optionalKey(Author),
  text: Schema.String,
  images: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({ description: "The names of the images attached." }),
  ),
  skills: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: "The skills it named." })),
  at: Schema.optionalKey(Schema.Number.annotate({ description: "When it was written, ms since the epoch." })),
}).annotate({ description: "What a person wrote." })

export const InboundRow = Schema.TaggedStruct("inbound", {
  id: rowId,
  entry: Schema.Int,
  source: Schema.Literals(["worker", "job"]).annotate({
    description:
      "worker: what a worker sent. job: the end of background work: a command sigma started in the background or a person moved there, or work its harness started.",
  }),
  name: Schema.String.annotate({ description: "The worker's path, or the job's title." }),
  status: Schema.optionalKey(Schema.Literals(["done", "failed", "stopped", "cut off"])),
  text: Schema.String,
}).annotate({ description: "Input no person wrote." })

export const AssistantRow = Schema.TaggedStruct("assistant", {
  id: rowId,
  entry: Schema.optionalKey(Schema.Int.annotate({ description: "Absent while it is being written." })),
  text: Schema.String.annotate({ description: "Markdown. While streaming it grows by appends." }),
  streaming: Schema.optionalKey(Schema.Literal(true)),
  at: Schema.optionalKey(Schema.Number),
}).annotate({ description: "What the model said." })

export const ReasoningRow = Schema.TaggedStruct("reasoning", {
  id: rowId,
  text: Schema.String,
  streaming: Schema.optionalKey(Schema.Literal(true)),
}).annotate({ description: "What the model thought, where its harness shows it." })

export const CallReceived = Schema.Struct({
  from: Schema.String.annotate({ description: "The worker's path." }),
  ...CallOutput.fields,
  final: Schema.optionalKey(
    Schema.Literal(true).annotate({ description: "The worker's answer: its run is over. Absent: a message it sent." }),
  ),
}).annotate({ description: "One thing a wait for workers received." })
export type CallReceived = typeof CallReceived.Type

export const CallRow = Schema.TaggedStruct("call", {
  id: rowId.annotate({ description: "The call's id." }),
  entry: Schema.Int.annotate({ description: "The entry that holds the call and its whole arguments." }),
  kind: ToolKind,
  name: Schema.String.annotate({ description: "The tool's name as its harness has it, such as Bash or run_command." }),
  subject: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "What it acts on in one line: the file, below the conversation's folder where it is; the command; the pattern; the address.",
    }),
  ),
  summary: Schema.optionalKey(Schema.String.annotate({ description: "What the model said the call is for." })),
  status: CallStatus,
  approval: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "While waiting: what approval/resolve takes. A script's call waits on the approval of a call the script made, which has no row.",
    }),
  ),
  answer: Schema.optionalKey(Schema.Struct({ allow: Schema.Boolean, author: Author })),
  diff: Schema.optionalKey(CallDiff.annotate({ description: "An edit's change, from its arguments." })),
  output: Schema.optionalKey(
    CallOutput.annotate({
      description:
        "Beside received: what sigma told the model about the wait, such as that it was cut short. Absent for a call that started an agent unless it failed: what the agent said is in its conversation.",
    }),
  ),
  received: Schema.optionalKey(
    Schema.Array(CallReceived).annotate({
      description: "What a wait for workers received, oldest first; empty when it ended with nothing.",
    }),
  ),
  result: Schema.optionalKey(Schema.Int.annotate({ description: "The entry that holds its whole result." })),
  agent: Schema.optionalKey(
    Schema.Struct({
      conversation: ConversationId.annotate({ description: "The agent's own conversation, which has a timeline too." }),
      title: Schema.String,
      agentType: Schema.optionalKey(Schema.String),
      state: Schema.optionalKey(
        Schema.Literals(["working", "done", "failed", "stopped", "cut off"]).annotate({
          description:
            "Absent for a worker, whose call answers as soon as it has started: status/watch says how its tree stands.",
        }),
      ),
    }).annotate({ description: "The agent the call started." }),
  ),
  background: Schema.optionalKey(
    Schema.Literals(["working", "done", "failed", "stopped", "cut off"]).annotate({
      description: "The call's work is background work, started so or moved there by a person, which stands so.",
    }),
  ),
  ms: Schema.optionalKey(Schema.Number.annotate({ description: "How long it took." })),
}).annotate({ description: "One call of a tool." })

export const WorkRow = Schema.TaggedStruct("work", {
  id: rowId,
  from: Schema.Int,
  to: Schema.Int.annotate({
    description: "timeline/rows with from, to and this row's id as work answers the calls it stands for.",
  }),
  calls: Schema.Record(Schema.String, Schema.Int).annotate({
    description: "How many calls of each ToolKind it holds.",
  }),
  files: Schema.Int.annotate({ description: "How many files its edits changed." }),
  ms: Schema.optionalKey(Schema.Number.annotate({ description: "How long the work took." })),
}).annotate({
  description:
    "Two or more calls that a run that is over made in a row, with what the model thought among them, folded into one row. What the model said stays a row of its own, and so does a call alone.",
})

export const NoticeRow = Schema.TaggedStruct("notice", {
  id: rowId,
  entry: Schema.Int,
  event: Schema.Literals([
    "started",
    "forked",
    "interrupted",
    "continued",
    "withdrew",
    "model",
    "reset",
    "compacted",
    "configured",
    "target_changed",
    "mcp_unlisted",
  ]),
  author: Schema.optionalKey(Author),
  text: Schema.String.annotate({ description: "What happened, in one line a client can show as it is." }),
  detail: Schema.optionalKey(Schema.String.annotate({ description: "A reset's handoff." })),
  requestId: Schema.optionalKey(
    Schema.String.annotate({ description: "An interrupt's: the requestId its client gave it." }),
  ),
  withdrawn: Schema.optionalKey(
    Schema.Array(WithdrawnPrompt).annotate({
      description: "An interrupt's: the people's inputs it withdrew, oldest first, as its answer listed them.",
    }),
  ),
}).annotate({ description: "Something that happened to the conversation, between its messages." })

export const EndRow = Schema.TaggedStruct("end", {
  id: rowId,
  entry: Schema.Int,
  outcome: Schema.Literals(["interrupted", "failed", "restart_limit"]),
  message: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(
    EndReason.annotate({ description: "Why, when a client acts on it: signed_out, so it offers to sign in again." }),
  ),
  provider: Schema.optionalKey(Schema.String.annotate({ description: "With a reason: the provider to sign in to." })),
}).annotate({ description: "A run ended without an answer. A run that answered has no such row." })

export const TimelineRow = Schema.Union([
  UserRow,
  InboundRow,
  AssistantRow,
  ReasoningRow,
  CallRow,
  WorkRow,
  NoticeRow,
  EndRow,
])
export type TimelineRow = typeof TimelineRow.Type

export const TimelineState = Schema.Struct({
  status: Schema.Literals(["idle", "working", "waiting"]).annotate({
    description: "waiting when a call of this conversation asks a person, working when its run works, idle otherwise.",
  }),
  since: Schema.optionalKey(
    Schema.Number.annotate({ description: "While not idle: when its run's input was written." }),
  ),
  model: ModelSelection,
  cwd: Schema.String,
  auto: Schema.Boolean.annotate({ description: "Every call runs without asking." }),
  approvals: Schema.Array(
    Schema.Struct({
      approval: Schema.String.annotate({ description: "What approval/resolve takes." }),
      call: Schema.String.annotate({ description: "The id of its call row." }),
      kind: ToolKind,
      name: Schema.String,
      subject: Schema.optionalKey(Schema.String),
      at: Schema.Number,
    }),
  ).annotate({ description: "The calls waiting for a person, oldest first." }),
  inbox: Schema.Array(
    Schema.Struct({
      submission: Schema.Int.annotate({ description: "What submission/withdraw and submission/update take." }),
      author: Schema.optionalKey(Author),
      text: Schema.String,
      steer: Schema.Boolean.annotate({
        description: "It enters the run at its next step; otherwise it waits for its end.",
      }),
    }),
  ).annotate({ description: "The inputs waiting in the inbox, oldest first." }),
  jobs: Schema.Array(
    Schema.Struct({
      id: Schema.String.annotate({
        description: "What job/stop takes; a worker's is its worker path, as /root/scout.",
      }),
      by: Schema.String.annotate({
        description:
          "Who runs it: the harness's name, as Claude Code, or sigma for a command it started in the background and for a worker.",
      }),
      kind: Schema.Literals(["agent", "command"]).annotate({
        description: "agent: a harness's subagent, or a worker with an assignment in flight.",
      }),
      title: Schema.String.annotate({ description: "What its call said of its work; a worker's name." }),
      call: Schema.String.annotate({
        description:
          "The id of the call that started it; for a worker, the call that gave its newest assignment, which another agent of its tree may have made in a conversation of its own.",
      }),
      conversation: Schema.optionalKey(
        ConversationId.annotate({ description: "A subagent's or a worker's own conversation." }),
      ),
    }),
  ).annotate({
    description:
      "The background work still going: the conversation's jobs in the order they started, then its workers with an assignment in flight, which leave the list when the worker answers or is stopped.",
  }),
  tokens: Schema.Number.annotate({ description: "What the conversation spent." }),
  context: Schema.optionalKey(
    Schema.Number.annotate({ description: "The tokens of its newest request: how full its context is." }),
  ),
  retry: Schema.optionalKey(
    Schema.Struct({ at: Schema.Number, error: Schema.String }).annotate({
      description: "The model failed; the run asks again at at.",
    }),
  ),
  compacting: Schema.optionalKey(Schema.Literal(true)),
  compactionFailed: Schema.optionalKey(
    Schema.String.annotate({ description: "Why the newest compaction failed, until one succeeds." }),
  ),
  reaching: Schema.optionalKey(Schema.Struct({ target: Schema.String, since: Schema.Number })),
}).annotate({ description: "What is true of the conversation now, beside its rows." })
export type TimelineState = typeof TimelineState.Type

export const Timeline = Schema.Struct({
  conversation: ConversationId,
  rows: Schema.Array(TimelineRow).annotate({ description: "Oldest first." }),
  before: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "The entry just before the window: timeline/rows with it as to answers the rows before these. A window can begin inside a run; the run's older work is then rows of that answer, and a work row of their own once it is over.",
    }),
  ),
  state: TimelineState,
})
export type Timeline = typeof Timeline.Type

export const TimelineStart = Schema.TaggedStruct("timeline", { timeline: Timeline })
export const TimelineChange = Schema.TaggedStruct("change", {
  ops: Schema.Array(Json).annotate({
    description:
      'What changed since the item before, in order, as paths into the timeline: ["s", path, value] sets, ["d", path] deletes a key, ["a", path, text] appends text, ["p", path, at, deleteCount, items] splices rows.',
  }),
})
export const TimelineItem = Schema.Union([TimelineStart, TimelineChange])
export type TimelineItem = typeof TimelineItem.Type

export const WatchTimeline = Rpc.make("timeline/watch", {
  payload: { conversation: ConversationId, window: Schema.optionalKey(Window) },
  success: TimelineItem.annotate({
    description:
      "The timeline of the window's entries, then its changes. A client that reads slowly gets fewer, larger changes, never an error; a client that reconnects watches again.",
  }),
  error: Schema.Union([NoSuchConversation, InvalidWindow]),
  stream: true,
})

export const TimelineRows = Rpc.make("timeline/rows", {
  payload: {
    conversation: ConversationId,
    from: Schema.optionalKey(Schema.Int.annotate({ description: "The oldest entry to read." })),
    to: Schema.optionalKey(
      Schema.Int.annotate({ description: "The newest entry to read; absent for the transcript's end." }),
    ),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description:
          "Without from: read back from to until this many rows are held, and on to where their run begins; 40.",
      }),
    ),
    work: Schema.optionalKey(
      rowId.annotate({
        description:
          "A work row's id, with its from and to: answer the calls and thoughts that row stands for, in place of the rows.",
      }),
    ),
  },
  success: Schema.Struct({
    rows: Schema.Array(TimelineRow).annotate({
      description:
        "The rows of committed entries, oldest first. A call reads as its result says, also when the result is past to; one with no result reads interrupted.",
    }),
    before: Schema.optionalKey(
      Schema.Int.annotate({
        description: "The entry before these rows, when there is one: with it as to, the rows before these.",
      }),
    ),
  }),
  error: NoSuchConversation,
})

export const SigmaRpcs = RpcGroup.make(
  Initialize,
  RegisterMcpServer,
  StartConversation,
  ListConversations,
  Submit,
  Watch,
  Entries,
  ReadContext,
  SelectModel,
  ListSkills,
  Interrupt,
  Background,
  StopJob,
  Fork,
  Reset,
  Compact,
  Continue,
  Withdraw,
  Update,
  Configure,
  GetUsage,
  RunEphemeral,
  WatchTasks,
  ResolveApproval,
  WatchStatus,
  Shows,
  StopServer,
  ListProviders,
  ListModels,
  StartAuth,
  RespondAuth,
  CancelAuth,
  Logout,
  WatchAuth,
  StartInstall,
  CancelInstall,
  WatchInstall,
  WatchTimeline,
  TimelineRows,
)
