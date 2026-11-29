#!/usr/bin/env bun
// A client that stays connected to a run's server with one status/watch open, as a client that draws keeps one, so
// the server does not exit at idle. drive.ts `client` runs it in a tmux window; it exits when the server ends the watch or the
// connection, as when the server is stopped or killed.
import { RawClient } from "../../../packages/sigma/test/support/raw.ts"

const [socket] = process.argv.slice(2)
const client = await RawClient.connect(socket!)
const status = client.watch("status/watch")
await status.until((items) => items.length > 0)
console.log(`watching ${socket}`)
await Promise.race([status.ended, client.closed])
console.log("the server closed the connection")
client.close()
