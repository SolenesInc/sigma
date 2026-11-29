// A timeline as lines of text: what a client would show of a conversation, for a person or an agent to read. A wait
// that times out prints it. Tests assert on rows and state, never on this text.
import type { Timeline, TimelineRow, TimelineState } from "@sigma/protocol"

const indent = (text: string) =>
  text
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => "    " + line)
    .join("\n")

// A text past this reads as its start: the width the server gives a call's subject, so a long prompt does not bury the
// rest of a failed wait's print.
const WIDTH = 240
const cut = (text: string) => (text.length > WIDTH ? text.slice(0, WIDTH - 1) + "…" : text)

const subjectOf = (call: { readonly name: string; readonly subject?: string }) =>
  call.subject === undefined ? call.name : call.name + "(" + call.subject + ")"

export const rowText = (row: TimelineRow): string => {
  switch (row._tag) {
    case "user": {
      const withs = [...(row.skills ?? []), ...(row.images ?? [])]
      return (
        (row.author?.name ?? "someone") +
        ": " +
        cut(row.text) +
        (withs.length === 0 ? "" : "\n    with " + withs.join(", "))
      )
    }
    case "inbound":
      return row.name + " (" + row.source + (row.status === undefined ? "" : ", " + row.status) + "): " + cut(row.text)
    case "assistant":
      return "sigma: " + cut(row.text) + (row.streaming === true ? " …" : "")
    case "reasoning":
      return "sigma thinks: " + cut(row.text) + (row.streaming === true ? " …" : "")
    case "call": {
      const parts = [
        "▸ " + subjectOf(row),
        row.status,
        ...(row.answer === undefined
          ? []
          : [(row.answer.allow ? "allowed" : "denied") + " by " + row.answer.author.name]),
        ...(row.approval === undefined ? [] : ["approval " + row.approval]),
        ...(row.agent === undefined
          ? []
          : [
              "⧉ " +
                row.agent.title +
                (row.agent.state === undefined ? "" : " " + row.agent.state) +
                " in conversation " +
                row.agent.conversation,
            ]),
        ...(row.background === undefined ? [] : ["in background " + row.background]),
      ]
      const below = [
        ...(row.output === undefined || row.output.text === "" ? [] : [row.output.text]),
        ...(row.received ?? []).map((each) => each.from + ": " + each.text),
      ]
      return parts.join(" · ") + below.map((text) => "\n" + indent(text)).join("")
    }
    case "work": {
      const calls = Object.entries(row.calls).map(([kind, count]) => String(count) + " " + kind)
      return "▸ worked: " + calls.join(", ") + " · entries " + String(row.from) + "-" + String(row.to)
    }
    case "notice":
      return "◆ " + row.text + (row.detail === undefined ? "" : "\n" + indent(row.detail))
    case "end":
      return "✗ " + row.outcome + (row.message === undefined ? "" : ": " + row.message)
  }
}

export const stateText = (state: TimelineState): string =>
  [
    [
      "── " + state.status,
      [state.model.provider, state.model.model, state.model.effort].filter((part) => part !== undefined).join(" "),
      state.cwd,
      ...(state.auto ? ["auto"] : []),
      String(state.tokens) + " tokens" + (state.context === undefined ? "" : ", context " + String(state.context)),
      ...(state.compacting === true ? ["compacting"] : []),
      ...(state.compactionFailed === undefined ? [] : ["compaction failed: " + state.compactionFailed]),
      ...(state.reaching === undefined ? [] : ["reaching " + state.reaching.target]),
      ...(state.retry === undefined ? [] : ["retrying: " + state.retry.error]),
    ].join(" · "),
    ...state.approvals.map((waiting) => "   approval " + waiting.approval + ": allow " + subjectOf(waiting) + "?"),
    ...state.inbox.map(
      (item) =>
        "   " +
        (item.steer ? "steer" : "follow-up") +
        " " +
        String(item.submission) +
        " by " +
        (item.author?.name ?? "someone") +
        ": " +
        cut(item.text),
    ),
    ...state.jobs.map((job) => "   job " + job.kind + ": " + job.title),
  ].join("\n")

export const timelineText = (timeline: Timeline, rows: ReadonlyArray<TimelineRow> = timeline.rows): string =>
  [
    "conversation " + timeline.conversation,
    ...(timeline.before === undefined ? [] : ["… earlier rows: timeline/rows with to " + timeline.before]),
    ...rows.map(rowText),
    stateText(timeline.state),
  ].join("\n")
