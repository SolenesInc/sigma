import { join } from "node:path"
import { RawClient } from "./raw.ts"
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

export const stopServer = async (home: ReturnType<typeof tempHome>) => {
  const client = await RawClient.connect(home.socket).catch(() => undefined)
  if (!client) return
  await client.call("server/stop").catch(() => undefined)
  client.close()
}
