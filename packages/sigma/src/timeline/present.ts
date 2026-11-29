// What a call is to a person, whichever harness named its tool: its kind, the one thing it acts on, and the part of its
// arguments or result worth a row. Claude Code, agy and sigma's own loop each name their tools their own way; the table
// below is the one place that knows those names.
import type { CallDiff, CallOutput, CallReceived, ToolKind } from "@sigma/protocol"

type Arguments = Readonly<Record<string, unknown>>

const FILE = ["file_path", "path", "notebook_path", "Path", "AbsolutePath", "TargetFile"] as const
const COMMAND = ["command", "CommandLine"] as const
const SOUGHT = ["pattern", "query", "Query", "DirectoryPath", "SearchPath", "path"] as const
const ADDRESS = ["url", "Url", "query", "Query"] as const
const AGENT = ["description", "task_name", "title"] as const

const KINDS: Readonly<Record<string, ToolKind>> = {
  read: "read",
  read_file: "read",
  view_file: "read",
  notebookread: "read",
  write: "edit",
  write_file: "edit",
  write_to_file: "edit",
  edit: "edit",
  edit_file: "edit",
  multiedit: "edit",
  notebookedit: "edit",
  apply_patch: "edit",
  replace_file_content: "edit",
  bash: "execute",
  powershell: "execute",
  run_command: "execute",
  bashoutput: "execute",
  killshell: "execute",
  command_status: "execute",
  grep: "search",
  glob: "search",
  ls: "search",
  list_dir: "search",
  grep_search: "search",
  find_by_name: "search",
  toolsearch: "search",
  tool_search: "search",
  webfetch: "fetch",
  websearch: "fetch",
  read_url_content: "fetch",
  search_web: "fetch",
  task: "agent",
  agent: "agent",
  start_worker: "agent",
  todowrite: "plan",
  update_plan: "plan",
}

const SUBJECTS: Readonly<Record<ToolKind, ReadonlyArray<string>>> = {
  read: FILE,
  edit: FILE,
  execute: COMMAND,
  search: SOUGHT,
  fetch: ADDRESS,
  agent: AGENT,
  plan: [],
  other: [...COMMAND, ...FILE, "pattern", "query", "url", "target", "task_name", "cell_id"],
}

/**
 * The characters of a subject a row carries. Receipt: of 132,956 calls in 400 Claude Code sessions, 83% of commands,
 * paths and patterns are this long or shorter; a row draws one line of it either way.
 */
const SUBJECT_WIDTH = 240
/**
 * The lines of a diff a row carries. Receipt: of 7,387 edits in those sessions the largest changed 375 lines, old and
 * new together, and 99% changed 62 or fewer. A written file is 186 lines at the median, so about half show whole.
 */
const DIFF_LINES = 200
/**
 * The characters of a result a row carries. Receipt: of 58,656 commands in those sessions 94.6% print 4,096 characters
 * or fewer, and 98.1% print 8,192. Of 71,538 other results 80.5% fit 1,024; a row shows the first lines of the rest.
 */
const OUTPUT_CHARS: Readonly<Record<ToolKind, number>> = {
  execute: 4096,
  read: 1024,
  search: 1024,
  fetch: 1024,
  agent: 1024,
  other: 1024,
  edit: 0,
  plan: 0,
}
/** A failed call shows at least this much. Receipt: of 2,741 errors in those sessions 95% fit, and 85.6% fit 1,024. */
const ERROR_CHARS = 4096

const OWN_PREFIX = "mcp__sigma__"

const argumentsOf = (input: unknown): Arguments =>
  typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Arguments) : {}

const stringOf = (args: Arguments, names: ReadonlyArray<string>) => {
  for (const name of names) {
    const value = args[name]
    if (typeof value === "string" && value !== "") return value
  }
  return undefined
}

export const kindOf = (name: string): ToolKind =>
  KINDS[(name.startsWith(OWN_PREFIX) ? name.slice(OWN_PREFIX.length) : name).toLowerCase()] ?? "other"

const below = (path: string, cwd: string) =>
  cwd !== "" && path.startsWith(cwd.endsWith("/") ? cwd : cwd + "/")
    ? path.slice(cwd.endsWith("/") ? cwd.length : cwd.length + 1)
    : path

const oneLine = (text: string) => {
  const line = text.split("\n", 1)[0]!
  return line.length > SUBJECT_WIDTH ? line.slice(0, SUBJECT_WIDTH - 1) + "…" : line
}

export type Presented = { readonly kind: ToolKind; readonly subject?: string; readonly summary?: string }

export const presentCall = (name: string, input: unknown, cwd: string): Presented => {
  const args = argumentsOf(input)
  const kind = kindOf(name)
  const found = stringOf(args, SUBJECTS[kind])
  const subject = found === undefined ? undefined : oneLine(kind === "execute" ? found : below(found, cwd))
  const said = stringOf(args, kind === "agent" ? ["toolSummary"] : ["description", "toolSummary"])
  const summary = said === undefined || said === found ? undefined : oneLine(said)
  return { kind, ...(subject === undefined ? {} : { subject }), ...(summary === undefined ? {} : { summary }) }
}

const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"))

type Change = { readonly before: ReadonlyArray<string>; readonly after: ReadonlyArray<string> }

const CONTEXT = 2
/**
 * Past this many cells the line-by-line comparison is skipped and the change reads as its old lines, then its new.
 * Receipt: 500 lines against 500 compare in 1.25 ms; the largest edit measured is 188 lines against 188.
 */
const COMPARE_CELLS = 250_000

/** The lines two texts share, in order, as index pairs: a longest common subsequence. */
const shared = (before: ReadonlyArray<string>, after: ReadonlyArray<string>): Array<readonly [number, number]> => {
  const rows = before.length
  const columns = after.length
  if (rows * columns > COMPARE_CELLS) return []
  const lengths = new Uint32Array((rows + 1) * (columns + 1))
  for (let row = rows - 1; row >= 0; row--)
    for (let column = columns - 1; column >= 0; column--)
      lengths[row * (columns + 1) + column] =
        before[row] === after[column]
          ? lengths[(row + 1) * (columns + 1) + column + 1]! + 1
          : Math.max(lengths[(row + 1) * (columns + 1) + column]!, lengths[row * (columns + 1) + column + 1]!)
  const pairs: Array<readonly [number, number]> = []
  let row = 0
  let column = 0
  while (row < rows && column < columns) {
    if (before[row] === after[column]) pairs.push([row++, column++])
    else if (lengths[(row + 1) * (columns + 1) + column]! >= lengths[row * (columns + 1) + column + 1]!) row++
    else column++
  }
  return pairs
}

const hunk = ({ before, after }: Change): { lines: string[]; added: number; removed: number } => {
  const marked: string[] = []
  let row = 0
  let column = 0
  let added = 0
  let removed = 0
  for (const [same, also] of [...shared(before, after), [before.length, after.length] as const]) {
    for (; row < same; row++, removed++) marked.push("-" + before[row]!)
    for (; column < also; column++, added++) marked.push("+" + after[column]!)
    if (same < before.length) marked.push(" " + before[same]!)
    row = same + 1
    column = also + 1
  }
  const near = marked.map((line, index) =>
    line.startsWith(" ")
      ? marked.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((each) => !each.startsWith(" "))
      : true,
  )
  return { lines: marked.filter((_, index) => near[index]), added, removed }
}

const changesOf = (args: Arguments): ReadonlyArray<Change> | undefined => {
  const pair = (before: unknown, after: unknown): Change | undefined =>
    typeof before === "string" && typeof after === "string"
      ? { before: linesOf(before), after: linesOf(after) }
      : undefined
  const edits = args["edits"]
  if (Array.isArray(edits)) {
    const changes = edits.flatMap((edit) => {
      const each = argumentsOf(edit)
      const change = pair(each["old_string"] ?? each["oldText"], each["new_string"] ?? each["newText"])
      return change === undefined ? [] : [change]
    })
    return changes.length === 0 ? undefined : changes
  }
  const replaced = pair(args["old_string"] ?? args["Target"], args["new_string"] ?? args["Replacement"])
  if (replaced !== undefined) return [replaced]
  const written = args["content"] ?? args["Content"]
  return typeof written === "string" ? [{ before: [], after: linesOf(written) }] : undefined
}

const patchLines = (patch: string) =>
  linesOf(patch).filter((line) => /^[ +-]/.test(line) && !line.startsWith("+++") && !line.startsWith("---"))

export const diffOf = (name: string, input: unknown): CallDiff | undefined => {
  if (kindOf(name) !== "edit") return undefined
  const args = argumentsOf(input)
  const patch = args["patch"] ?? args["input"]
  let lines: string[]
  let added = 0
  let removed = 0
  if (typeof patch === "string") {
    lines = patchLines(patch)
    added = lines.filter((line) => line.startsWith("+")).length
    removed = lines.filter((line) => line.startsWith("-")).length
  } else {
    const changes = changesOf(args)
    if (changes === undefined) return undefined
    lines = []
    for (const change of changes) {
      const made = hunk(change)
      lines.push(...made.lines)
      added += made.added
      removed += made.removed
    }
  }
  const truncated = lines.length > DIFF_LINES
  return {
    added,
    removed,
    patch: (truncated ? lines.slice(0, DIFF_LINES) : lines).join("\n"),
    ...(truncated ? { truncated: true as const } : {}),
  }
}

/** A command's end is what a person reads, anything else's start. */
export const outputOf = (kind: ToolKind, text: string, isError: boolean): CallOutput | undefined => {
  const limit = isError ? Math.max(OUTPUT_CHARS[kind], ERROR_CHARS) : OUTPUT_CHARS[kind]
  const whole = text.replace(/\r\n/g, "\n").replace(/\n+$/, "")
  if (limit === 0 || whole === "") return undefined
  if (whole.length <= limit) return { text: whole }
  if (kind !== "execute") return { text: whole.slice(0, limit), truncated: true }
  const cut = whole.slice(whole.length - limit)
  const line = cut.indexOf("\n")
  return { text: line === -1 ? cut : cut.slice(line + 1), truncated: true }
}

/**
 * How a wait for workers ended, from its result's text: what it received, and what sigma told the model about the wait,
 * such as that it was cut short. Not a wait's result: `undefined`. Every harness names the tool `wait_worker`.
 */
export const waitOf = (
  name: string,
  text: string,
): { readonly received: ReadonlyArray<CallReceived>; readonly message?: string } | undefined => {
  if (name !== "wait_worker") return undefined
  let result: { received?: unknown; message?: unknown } | null
  try {
    result = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!Array.isArray(result?.received)) return undefined
  return {
    received: result.received.flatMap((each: { from?: unknown; kind?: unknown; text?: unknown } | null) =>
      typeof each?.from === "string" && typeof each.text === "string"
        ? [
            {
              from: each.from,
              ...(outputOf("other", each.text, false) ?? { text: "" }),
              ...(each.kind === "final_answer" ? { final: true as const } : {}),
            },
          ]
        : [],
    ),
    ...(typeof result.message === "string" ? { message: result.message } : {}),
  }
}

/** The files a call's edit changed, for a count: its subject, or each file a patch names. */
export const filesOf = (name: string, input: unknown, cwd: string): ReadonlyArray<string> => {
  if (kindOf(name) !== "edit") return []
  const args = argumentsOf(input)
  const patch = args["patch"] ?? args["input"]
  if (typeof patch === "string") {
    const named = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1]!)
    if (named.length > 0) return named
  }
  const path = stringOf(args, FILE)
  return path === undefined ? [] : [below(path, cwd)]
}
