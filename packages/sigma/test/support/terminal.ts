import { join } from "node:path"
import { PROTOCOL_VERSION } from "@sigma/protocol"
import { DEADLINE, deadline, RawClient } from "./raw.ts"
import type { tempHome } from "./server.ts"

const MAIN = join(import.meta.dir, "../../src/main.ts")

export const sigmaEnv = (home: ReturnType<typeof tempHome>, extra: Record<string, string> = {}) => ({
  ...process.env,
  SIGMA_HOME: home.dir,
  SIGMA_MODEL_SCRIPT: "",
  SIGMA_CLAUDE: join(import.meta.dir, "fake-claude"),
  FAKE_CLAUDE_FIXTURE: join(import.meta.dir, "../../../../fixtures/claude/models.ndjson"),
  FAKE_CLAUDE_DIR: join(home.dir, "fake-claude"),
  SIGMA_AGY: join(import.meta.dir, "fake-agy"),
  FAKE_AGY_DIR: join(home.dir, "fake-agy"),
  USER: "ada",
  ...extra,
})

/** Runs `sigma` with `args`; `stdin`, when given, is what it reads. */
export const sigma = (
  args: Array<string>,
  env: Record<string, string | undefined>,
  cwd = env.SIGMA_HOME!,
  stdin?: string,
) =>
  Bun.spawn(["bun", MAIN, ...args], {
    env,
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    ...(stdin === undefined ? {} : { stdin: new Blob([stdin]) }),
  })

/**
 * Stops the server serving `home`, when one answers: it answers the stop and closes the connection. One that does not by
 * the deadline is killed by the process ID it gave, and the stop fails naming it, so a server that cannot stop fails
 * its test instead of outliving it. A server that closes its connection and then hangs on its way out is not caught:
 * nothing signals a process's exit to a test that did not start it.
 */
export const stopServer = async (home: ReturnType<typeof tempHome>) => {
  const client = await RawClient.connect(home.socket).catch(() => undefined)
  if (!client) return
  try {
    const hello = await Promise.race([
      client.call("initialize", { client: "test", version: "0", protocol: PROTOCOL_VERSION }),
      client.closed,
    ])
    // Closed first: the server was already stopping.
    if (hello === undefined) return
    const pid = hello.result.pid as number
    const stopped = await Promise.race([
      client.call("server/stop").then(() => deadline(client.closed, DEADLINE, "the stopped server closing")),
      client.closed,
    ]).then(
      () => true,
      () => false,
    )
    if (stopped) return
    process.kill(pid, "SIGKILL")
    throw new Error(`the server ${pid} serving ${home.dir} did not stop by the deadline, so the test killed it`)
  } finally {
    client.close()
  }
}
