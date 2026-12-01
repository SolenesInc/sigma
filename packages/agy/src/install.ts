// Sigma's own agy: downloaded from Google for this machine, checked against the sha512 Google's manifest gives, and kept
// in the home's runtime folder, where it runs when PATH has no agy (plot s-5s4wa1, D6). The manifest at
// `<manifests>/<target>.json` names the newest version, its archive and the archive's sha512 (F5); the address is in no
// Google documentation. The archive holds one program, `antigravity`. agy updates itself in place (measured on
// 1.5.18: its folder held 1.5.21 and the replaced binary as `antigravity.<n>.old`), so sigma downloads once and never
// over a program that is there. An install builds in a folder of its own beside the program and moves the program in
// last, so one that fails or is stopped leaves no program behind.
import { type InstallStep, type OwnProgram, ProviderError } from "@sigma/models"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { Effect, Option, Schema, Semaphore, Stream } from "effect"

/** The shared agy installation and the changes to the program it owns. */
export interface AgyInstallation extends OwnProgram {
  readonly generation: () => number
}

/** Where Google lists the newest agy of each platform (F5). */
export const MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests"

/** The program Google's archive holds. */
const PROGRAM = "antigravity"

/** What an install's own folder is named by, so the next install can remove one a stopped server left. */
const STAGING = ".install-"

/**
 * A tripwire on the download's size: a server that streams without end fails here, not when the disk is full. The
 * archive of 1.5.21 for linux_amd64 measured 104,333,765 bytes; this is ten times that.
 */
const MOST_BYTES = 1024 * 1024 * 1024

/** Where sigma keeps its own agy, and where it learns of the newest. */
export interface AgyRuntime {
  /** The folder sigma's own agy lives in. */
  readonly dir: string
  /** The address of Google's manifests: `MANIFESTS`, or a fake's in tests. */
  readonly manifests: string
}

/** Sigma's own agy in `dir`, whether or not it is there. */
export const runtimeProgram = (dir: string) => join(dir, PROGRAM)

/**
 * The manifest's name for this machine, such as `linux_amd64` or `darwin_arm64`, with `_musl` on a musl Linux;
 * undefined where Google publishes no agy sigma can run. Google publishes these six (measured 2026-12-01).
 */
export const targetOf = (platform: string = process.platform, arch: string = process.arch) => {
  if ((platform !== "linux" && platform !== "darwin") || (arch !== "x64" && arch !== "arm64")) return undefined
  const cpu = arch === "x64" ? "amd64" : "arm64"
  const musl = platform === "linux" && existsSync(`/lib/libc.musl-${arch === "x64" ? "x86_64" : "aarch64"}.so.1`)
  return `${platform}_${cpu}${musl ? "_musl" : ""}`
}

const Manifest = Schema.Struct({
  version: Schema.String,
  url: Schema.String,
  sha512: Schema.String.check(Schema.isPattern(/^[0-9a-fA-F]{128}$/)),
})

const failure = (message: string) => new ProviderError({ message })

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Google's newest agy for `target`. */
const newest = (runtime: AgyRuntime, target: string) =>
  Effect.gen(function* () {
    const address = `${runtime.manifests}/${target}.json`
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(address, { signal }),
      catch: (error) => failure(`could not reach ${address}: ${reasonOf(error)}`),
    })
    if (!response.ok) return yield* failure(`${address} answered ${response.status}`)
    const body = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => failure(`${address} did not answer JSON`),
    })
    return yield* Effect.mapError(Schema.decodeUnknownEffect(Manifest)(body), () =>
      failure(`${address} did not name a version, an archive and its sha512`),
    )
  })

/** Downloads `url` to `file`, telling `progress` each whole percent that arrives; the download's sha512, in hex. */
const download = (url: string, file: string, progress: (step: InstallStep) => Effect.Effect<void>) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(url, { signal }),
      catch: (error) => failure(`could not download ${url}: ${reasonOf(error)}`),
    })
    if (!response.ok || response.body === null) return yield* failure(`${url} answered ${response.status}`)
    const size = Number(response.headers.get("content-length")) || undefined
    const hash = new Bun.CryptoHasher("sha512")
    const sink = Bun.file(file).writer()
    let received = 0
    let shown = -1
    yield* Stream.fromReadableStream({
      evaluate: () => response.body!,
      onError: (error) => failure(`the download of ${url} broke off: ${reasonOf(error)}`),
    }).pipe(
      Stream.runForEach((chunk: Uint8Array) =>
        Effect.gen(function* () {
          received += chunk.byteLength
          if (received > MOST_BYTES) return yield* failure(`${url} sent more than ${MOST_BYTES} bytes`)
          hash.update(chunk)
          sink.write(chunk)
          if (size === undefined) return
          const percent = Math.min(100, Math.floor((received * 100) / size))
          if (percent === shown) return
          shown = percent
          yield* progress({ phase: "downloading", fraction: percent / 100 })
        }),
      ),
      Effect.ensuring(Effect.promise(async () => void (await sink.end()))),
    )
    return hash.digest("hex")
  })

/** Unpacks Google's archive into `into`: the program it holds. */
const unpack = (archive: string, into: string) =>
  Effect.gen(function* () {
    const tar = Bun.spawn(["tar", "-xzf", archive, "-C", into], { stdout: "ignore", stderr: "pipe" })
    const [code, stderr] = yield* Effect.onInterrupt(
      Effect.promise(() => Promise.all([tar.exited, new Response(tar.stderr).text()])),
      () => Effect.sync(() => tar.kill()),
    )
    if (code !== 0) return yield* failure(`could not unpack agy's archive: ${stderr.trim() || `tar exited ${code}`}`)
    const program = join(into, PROGRAM)
    if (!existsSync(program) || !statSync(program).isFile()) {
      return yield* failure(`agy's archive holds no ${PROGRAM}`)
    }
    chmodSync(program, 0o755)
    return program
  })

/**
 * Sigma's own agy in `runtime.dir`, which every agy provider of the home shares: one install or removal at a time, and
 * a removal is refused while an install runs.
 */
export const agyInstaller = (runtime: AgyRuntime, target: string): AgyInstallation => {
  let generation = 0
  const one = Semaphore.makeUnsafe(1)
  const install = (progress: (step: InstallStep) => Effect.Effect<void>): Effect.Effect<string, ProviderError> =>
    one.withPermits(1)(
      Effect.gen(function* () {
        const program = runtimeProgram(runtime.dir)
        // What runs is what counts: a program that lost its execute bit is installed again.
        if (Bun.which(program) !== null) return "agy is installed"
        mkdirSync(runtime.dir, { recursive: true })
        // An install that a stopped server left is no one's now.
        for (const entry of readdirSync(runtime.dir)) {
          if (entry.startsWith(STAGING)) rmSync(join(runtime.dir, entry), { recursive: true, force: true })
        }
        const manifest = yield* newest(runtime, target)
        return yield* Effect.acquireUseRelease(
          Effect.sync(() => mkdtempSync(join(runtime.dir, STAGING))),
          (staging) =>
            Effect.gen(function* () {
              const archive = join(staging, "agy.tar.gz")
              const sha512 = yield* download(manifest.url, archive, progress)
              yield* progress({ phase: "verifying" })
              if (sha512 !== manifest.sha512.toLowerCase()) {
                return yield* failure(
                  `the download of agy ${manifest.version} does not match its sha512; nothing was installed`,
                )
              }
              const unpacked = yield* unpack(archive, staging)
              renameSync(unpacked, program)
              generation++
              return `agy ${manifest.version}`
            }),
          (staging) => Effect.sync(() => rmSync(staging, { recursive: true, force: true })),
        )
      }),
    )
  // The folder goes whole: the program, what agy's own updates left beside it, and what a stopped install left.
  const remove = Effect.flatMap(
    one.withPermitsIfAvailable(1)(
      Effect.try({
        try: () => {
          const present = existsSync(runtimeProgram(runtime.dir))
          rmSync(runtime.dir, { recursive: true, force: true })
          if (present) generation++
        },
        catch: (error) => failure(`could not remove ${runtime.dir}: ${reasonOf(error)}`),
      }),
    ),
    (removed) =>
      Option.isSome(removed)
        ? Effect.void
        : Effect.fail(failure("agy is being installed; cancel the install or wait for it to end")),
  )
  return { install, remove, present: () => existsSync(runtimeProgram(runtime.dir)), generation: () => generation }
}
