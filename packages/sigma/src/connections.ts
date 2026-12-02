// The connections to the home's socket, for what a connection owns: each owner hears when its connection ends.
import * as RpcServer from "effect/rpc/RpcServer"
import { Context, Effect, Layer, Queue } from "effect"

export class Connections extends Context.Service<
  Connections,
  {
    /** Runs `ended` once connection `id` closes, or now when it already has. */
    readonly onEnd: (id: number, ended: Effect.Effect<void>) => Effect.Effect<void>
  }
>()("sigma/Connections") {}

/**
 * The protocol of the layer below, which RpcServer serves, with `Connections` over it. RpcServer takes each closed
 * connection from the protocol's `disconnects`, so it gets them from here; each owner hears on a fiber of its own, so
 * a slow or failing one holds up no other connection's end.
 */
export const connectionsLayer = Layer.effectContext(
  Effect.gen(function* () {
    const protocol = yield* RpcServer.Protocol
    const scope = yield* Effect.scope
    const owners = new Map<number, Array<Effect.Effect<void>>>()
    const disconnects = yield* Queue.unbounded<number>()
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.flatMap(Queue.take(protocol.disconnects), (id) => {
          const ended = owners.get(id) ?? []
          owners.delete(id)
          return Effect.andThen(
            Queue.offer(disconnects, id),
            Effect.forEach(ended, (owner) => Effect.forkIn(Effect.ignoreCause(owner), scope), { discard: true }),
          )
        }),
      ),
    )
    const onEnd = (id: number, ended: Effect.Effect<void>) =>
      Effect.flatMap(protocol.clientIds, (open) => {
        if (!open.has(id)) return ended
        owners.set(id, [...(owners.get(id) ?? []), ended])
        return Effect.void
      })
    return Context.make(RpcServer.Protocol, { ...protocol, disconnects }).pipe(
      Context.add(Connections, Connections.of({ onEnd })),
    )
  }),
)
