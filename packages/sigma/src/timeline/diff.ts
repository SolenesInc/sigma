// What changed between two timelines, as the operations a client applies to the one it holds: rows spliced in and
// out, a field set or deleted, text appended. A row that only grew costs its new characters, not itself again.
import type { JsonValue, NonEmptyPath, Op } from "@sigma/delta"
import type { Timeline, TimelineRow } from "@sigma/protocol"

/** The operations a timeline changes by: the subset of the view's that sets, deletes, appends text and splices. */
export type TimelineOp = Extract<Op, readonly ["s" | "d" | "a" | "p", ...unknown[]]>

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const same = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((each, index) => same(each, right[index]))
  if (isRecord(left) && isRecord(right)) {
    const keys = Object.keys(left)
    return keys.length === Object.keys(right).length && keys.every((key) => key in right && same(left[key], right[key]))
  }
  return false
}

const within = (
  ops: TimelineOp[],
  path: NonEmptyPath,
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
) => {
  for (const key of Object.keys(before)) if (!(key in after)) ops.push(["d", [...path, key]])
  for (const [key, value] of Object.entries(after)) {
    const held = before[key]
    if (same(held, value)) continue
    const at: NonEmptyPath = [...path, key]
    if (typeof held === "string" && typeof value === "string" && held !== "" && value.startsWith(held))
      ops.push(["a", at, value.slice(held.length)])
    else if (isRecord(held) && isRecord(value)) within(ops, at, held, value)
    else ops.push(["s", at, value as JsonValue])
  }
}

/** Whether two rows are one row at two moments: the same id, or text being written that its entry now holds. */
const akin = (held: TimelineRow, next: TimelineRow) =>
  held.id === next.id ||
  (held._tag === next._tag &&
    (held._tag === "assistant" || held._tag === "reasoning") &&
    held.streaming === true &&
    (next as typeof held).text.startsWith(held.text))

/**
 * Past this many pairs the rows between the matching ends are replaced whole instead of matched. Receipt: 100 rows
 * against 100 match in 0.09 ms; a run in 400 Claude Code sessions is 9 rows at the median, and 90% are 122 or fewer.
 */
const MATCH_CELLS = 10_000

/** The rows of two stretches that are one row at two moments, in order, as index pairs. */
const matched = (
  old: ReadonlyArray<TimelineRow>,
  now: ReadonlyArray<TimelineRow>,
): Array<readonly [number, number]> => {
  if (old.length === 0 || now.length === 0 || old.length * now.length > MATCH_CELLS) return []
  const width = now.length + 1
  const lengths = new Uint16Array((old.length + 1) * width)
  for (let row = old.length - 1; row >= 0; row--)
    for (let column = now.length - 1; column >= 0; column--)
      lengths[row * width + column] = akin(old[row]!, now[column]!)
        ? lengths[(row + 1) * width + column + 1]! + 1
        : Math.max(lengths[(row + 1) * width + column]!, lengths[row * width + column + 1]!)
  const pairs: Array<readonly [number, number]> = []
  let row = 0
  let column = 0
  while (row < old.length && column < now.length) {
    if (akin(old[row]!, now[column]!)) pairs.push([row++, column++])
    else if (lengths[(row + 1) * width + column]! >= lengths[row * width + column + 1]!) row++
    else column++
  }
  return pairs
}

/**
 * The operations that make before into after. Rows are matched by id from both ends, and between the ends as far as
 * they are the same rows; a matched row changes in place, the rest are spliced. The operations run from the last row
 * to the first, so each names a place nothing before it has moved.
 */
export const diffTimeline = (before: Timeline, after: Timeline): TimelineOp[] => {
  const ops: TimelineOp[] = []
  const old = before.rows
  const now = after.rows
  let head = 0
  while (head < old.length && head < now.length && old[head]!.id === now[head]!.id) head++
  let tail = 0
  while (
    tail < old.length - head &&
    tail < now.length - head &&
    old[old.length - 1 - tail]!.id === now[now.length - 1 - tail]!.id
  )
    tail++
  const change = (index: number, held: TimelineRow, next: TimelineRow) =>
    within(ops, ["rows", index], held as Readonly<Record<string, unknown>>, next as Readonly<Record<string, unknown>>)
  for (let index = tail; index > 0; index--)
    change(old.length - index, old[old.length - index]!, now[now.length - index]!)
  const pairs = matched(old.slice(head, old.length - tail), now.slice(head, now.length - tail))
  let oldEnd = old.length - tail
  let nowEnd = now.length - tail
  for (const [row, column] of [...pairs].reverse().concat([[-1, -1]])) {
    const oldFrom = head + row + 1
    const nowFrom = head + column + 1
    if (oldEnd > oldFrom || nowEnd > nowFrom)
      ops.push(["p", ["rows"], oldFrom, oldEnd - oldFrom, now.slice(nowFrom, nowEnd) as unknown as JsonValue[]])
    if (row >= 0) change(head + row, old[head + row]!, now[head + column]!)
    oldEnd = head + row
    nowEnd = head + column
  }
  for (let index = head - 1; index >= 0; index--) change(index, old[index]!, now[index]!)
  if (before.before !== after.before)
    ops.push(after.before === undefined ? ["d", ["before"]] : ["s", ["before"], after.before])
  within(
    ops,
    ["state"],
    before.state as Readonly<Record<string, unknown>>,
    after.state as Readonly<Record<string, unknown>>,
  )
  return ops
}
