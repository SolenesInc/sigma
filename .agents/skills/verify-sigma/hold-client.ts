#!/usr/bin/env bun
// A client that stays connected to a run's server. drive.ts runs it in a tmux window, in one of two ways:
// - `client`: one status/watch open, as a client that draws keeps one, so the server does not exit at idle.
// - `rpc <method> <params> --hold`: one call, whose reply it prints as one JSON line, then it holds the connection, as
//   a client that started a sign-in on it does, so what the call started lasts while the window does.
// It exits when the server ends the watch or the connection, as when the server is stopped or killed.
import { RawClient } from "../../../packages/sigma/test/support/raw.ts"

const [socket, method, params] = process.argv.slice(2)
const client = await RawClient.connect(socket!)
if (method === undefined) {
  const status = client.watch("status/watch")
  await status.until((items) => items.length > 0)
  console.log(`watching ${socket}`)
  await Promise.race([status.ended, client.closed])
} else {
  console.log(JSON.stringify(await client.call(method, params === undefined ? undefined : JSON.parse(params))))
  console.log(`holding ${socket}`)
  await client.closed
}
console.log("the server closed the connection")
client.close()
