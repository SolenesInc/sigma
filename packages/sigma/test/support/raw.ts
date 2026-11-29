import * as Net from "node:net"

export interface Reply {
  readonly result?: any
  readonly error?: {
    readonly message: string
    readonly data: Array<{ _tag: string; error?: { _tag: string }; defect?: unknown }>
  }
}

export interface Watch<A> {
  readonly id: number
  readonly items: Array<A>
  readonly ended: Promise<Reply>
  readonly until: (predicate: (items: ReadonlyArray<A>) => boolean, ms?: number) => Promise<void>
}

// A tripwire every wait shares: a healthy wait on a busy machine stays under it, and a hang fails naming the condition.
// In two full `bun run check`s beside `scripts/under-load.ts`'s 48 spinners on 24 cores (load 118 and 123), the
// slowest of 2508 waits took 10.2 s (a conversation/watch condition) and the slowest server start 6.3 s; 15 starts at
// load 161 took up to 26 s. 90 s is past three times either.
export const DEADLINE = 90_000

// A tripwire on a whole test, past DEADLINE so a hang fails on its wait and names it. In those same checks the slowest
// test in any package took 19.3 s (view-slow-folding) and the slowest sigma test 18.8 s (crash-limit); a test makes
// several waits, and 240 s leaves each room. Check gives it to every package's tests.
export const TEST_TIMEOUT = 240_000

/** `promise`, or a failure naming `what` after `ms`; the timer goes once it settles, so it keeps no process alive. */
export const deadline = <A>(promise: Promise<A>, ms: number, what: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      // clock: the tripwire every wait shares
      timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${what}`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

export const errorTag = (reply: Reply) => reply.error?.data.find((failure) => failure._tag === "Fail")?.error?._tag

export class RawClient {
  private buffer = ""
  private nextId = 1
  private readonly pending = new Map<number, (reply: Reply) => void>()
  private readonly chunks = new Map<number, (values: Array<any>) => void>()
  /** Settles once the connection is gone, whichever side closed it. */
  readonly closed: Promise<void>

  private constructor(
    private readonly socket: Net.Socket,
    private ack: boolean,
  ) {
    this.closed = new Promise((resolve) => socket.once("close", () => resolve()))
    socket.setEncoding("utf8")
    socket.on("data", (data: string) => {
      this.buffer += data
      let newline: number
      while ((newline = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, newline)
        this.buffer = this.buffer.slice(newline + 1)
        if (line) this.receive(JSON.parse(line))
      }
    })
  }

  static connect(path: string, options: { readonly ack?: boolean } = {}) {
    return new Promise<RawClient>((resolve, reject) => {
      const socket = Net.connect(path)
      socket.once("error", reject)
      socket.once("connect", () => resolve(new RawClient(socket, options.ack ?? true)))
    })
  }

  private receive(message: any) {
    if (message.chunk) {
      this.chunks.get(message.id)?.(message.result)
      if (this.ack) this.send({ jsonrpc: "2.0", method: "@effect/rpc/Ack", params: { requestId: message.id } })
      return
    }
    const resolve = this.pending.get(message.id)
    this.pending.delete(message.id)
    this.chunks.delete(message.id)
    resolve?.(message)
  }

  private send(message: unknown) {
    this.socket.write(JSON.stringify(message) + "\n")
  }

  call(method: string, params?: unknown): Promise<Reply> {
    const id = this.nextId++
    const reply = new Promise<Reply>((resolve) => this.pending.set(id, resolve))
    this.send({ jsonrpc: "2.0", id, method, params })
    return deadline(reply, DEADLINE, method)
  }

  watch<A>(method: string, params?: unknown): Watch<A> {
    const id = this.nextId++
    const items: Array<A> = []
    const waiters = new Set<() => void>()
    this.chunks.set(id, (values) => {
      items.push(...values)
      for (const waiter of waiters) waiter()
    })
    const ended = new Promise<Reply>((resolve) => this.pending.set(id, resolve))
    this.send({ jsonrpc: "2.0", id, method, params })
    const until = (predicate: (items: ReadonlyArray<A>) => boolean, ms = DEADLINE) =>
      deadline(
        new Promise<void>((resolve) => {
          const check = () => {
            if (!predicate(items)) return
            waiters.delete(check)
            resolve()
          }
          waiters.add(check)
          check()
        }),
        ms,
        `${method} condition`,
      )
    return { id, items, ended, until }
  }

  interrupt(requestId: number) {
    this.send({ jsonrpc: "2.0", method: "@effect/rpc/Interrupt", params: { requestId } })
  }

  resumeAcks(requestId: number) {
    this.ack = true
    this.send({ jsonrpc: "2.0", method: "@effect/rpc/Ack", params: { requestId } })
  }

  close() {
    this.socket.destroy()
  }
}

/**
 * Connects, asks `requests` times for `method`, far more answer than the socket buffers, and hangs up on the first
 * bytes of the answer, so the server is still writing when the client goes. Resolves once the socket has closed.
 */
export const hangUpMidAnswer = async (path: string, method: string, params: unknown, requests = 8) => {
  const socket = Net.connect(path)
  await deadline(new Promise((resolve) => socket.once("connect", resolve)), DEADLINE, "connect")
  const lines = Array.from({ length: requests }, (_, i) =>
    JSON.stringify({ jsonrpc: "2.0", id: i + 1, method, params }),
  )
  socket.write(lines.join("\n") + "\n")
  await deadline(new Promise((resolve) => socket.once("data", resolve)), DEADLINE, `${method} answer`)
  const closed = new Promise((resolve) => socket.once("close", resolve))
  socket.destroy()
  await closed
}

/**
 * Ends each fake harness process that `log` names and that has not logged its exit. The server ends a harness's process
 * by closing its input, and one that misses that would outlive its test: nothing else ends it once the test's process is
 * gone.
 */
export const endFakesLeftRunning = (log: ReadonlyArray<any>) => {
  const run = (entry: any) => (entry.probe === undefined ? `spawn ${entry.spawn}` : `probe ${entry.probe}`)
  const exited = new Set(log.filter((entry) => entry.exited !== undefined).map(run))
  for (const entry of log) {
    if (entry.pid === undefined || exited.has(run(entry))) continue
    try {
      process.kill(entry.pid, "SIGKILL")
    } catch {
      // It ended without logging, as one the server killed does.
    }
  }
}
