// A provider's credential_command, as a test plays it: each run is counted in `<dir>/runs`, and prints what
// `<dir>/answer.json` says, its stdout, its stderr and its exit code. `FakeCredentialCommand` writes that file.
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"

const dir = process.argv[2]!
appendFileSync(join(dir, "runs"), "run\n")
const answer = JSON.parse(readFileSync(join(dir, "answer.json"), "utf8"))
process.stdout.write(answer.stdout ?? "")
process.stderr.write(answer.stderr ?? "")
process.exit(answer.exit ?? 0)
