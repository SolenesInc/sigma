// `bun scripts/jobs-doc-size.ts [--jobs=N] [--command=C]`: how large a conversation's `jobs` document grows, and what
// each commit of it writes, after N commands started in the background (default 1,000 of `true`; `seq 1 2000` prints
// the most a report keeps). The receipt behind any cap on it.
//
// It drives the real server: a scripted model starts N background commands in one response, a `sigma exec`
// asks for them, and the server, started here and so killed by its own pid if it must be, exits by itself once idle.
// Then it reads a copy of the home's database. Every change to `jobs` stores the whole document (`checkpointWhen`
// always, history `latest`), so the bytes a commit writes are the document's size at that commit.
import { Database } from "bun:sqlite"
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const flag = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const jobs = Number(flag("jobs") ?? 1000)
const command = flag("command") ?? "true"
const dir = mkdtempSync(join(tmpdir(), "sigma-jobs-"))
const home = join(dir, "home")
const script = join(dir, "script.json")
writeFileSync(
  script,
  JSON.stringify([
    { tools: Array.from({ length: jobs }, () => ({ name: "bash", input: { command, background: true } })) },
    { text: "started them" },
  ]),
)
const env = { ...process.env, SIGMA_HOME: home, SIGMA_MODEL_SCRIPT: script }
const main = join(import.meta.dir, "../packages/sigma/src/main.ts")
const server = Bun.spawn(["bun", main, "serve"], { env, stdout: "ignore", stderr: "inherit" })
process.on("exit", () => server.kill("SIGKILL"))
const started = performance.now()
const exec = Bun.spawn(["bun", main, "exec", "--auto", "start them"], {
  env,
  cwd: dir,
  stdout: "ignore",
  stderr: "ignore",
})
if ((await exec.exited) !== 0) throw new Error("sigma exec failed")
// The server exits 30 s after its last run settles: every job has ended and told its conversation by then.
await server.exited
const seconds = (performance.now() - started) / 1000

const copy = join(dir, "copy.sqlite")
for (const suffix of ["", "-wal"]) {
  if (existsSync(join(home, `kernel.sqlite${suffix}`)))
    copyFileSync(join(home, `kernel.sqlite${suffix}`), copy + suffix)
}
const db = new Database(copy, { readonly: true })
const revisions = db
  .query<{ kind: string; bytes: number; content: string }, []>(
    `SELECT r.kind, length(r.content) AS bytes, r.content FROM document_revisions r
     JOIN documents d ON d.id = r.document_id WHERE d.kind = '"jobs"'`,
  )
  .all()
const reports = db
  .query<{ n: number }, []>("SELECT count(*) AS n FROM entries WHERE record ->> '$.kind' = 'job_report'")
  .get()!.n
db.close()
const latest = revisions.find((r) => r.kind === "base")
if (latest === undefined) throw new Error("no jobs document")
const records = Object.values(JSON.parse(latest.content).jobs as Record<string, { state: string }>)
const perJob = latest.bytes / records.length
// Each job commits the document twice, once as it starts and once as it ends, each time at its size then.
const written = Array.from({ length: jobs }, (_, k) => 2 * (k + 1) * perJob).reduce((a, b) => a + b, 0)
console.log(
  JSON.stringify(
    {
      jobs,
      command,
      records: records.length,
      ended: records.filter((r) => r.state !== "working").length,
      reports,
      revisionsKept: revisions.map((r) => r.kind),
      documentBytes: latest.bytes,
      bytesPerJob: Math.round(perJob),
      bytesPerCommitAtEnd: latest.bytes,
      bytesWrittenForAllJobs: Math.round(written),
      seconds: Math.round(seconds),
    },
    null,
    2,
  ),
)
rmSync(dir, { recursive: true, force: true })
