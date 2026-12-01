// Google's agy downloads as sigma's install meets them: the manifest of this machine's platform, naming an archive and
// its sha512, and the archive, which holds one program, `antigravity`, that is the fake agy. No test reaches Google.
import { targetOf } from "@sigma/agy"
import { createServer, type Server } from "node:http"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** The version the fake manifest names. */
export const AGY_VERSION = "1.5.21"

const FAKE_AGY = join(import.meta.dir, "fake-agy.ts")

export class FakeAgyDownloads {
  readonly dir = mkdtempSync("/tmp/sigma-agy-downloads-")
  /** The paths sigma asked for, in order. */
  readonly requested: Array<string> = []
  readonly #held: PromiseWithResolvers<void> | undefined
  readonly #halfSent = Promise.withResolvers<void>()
  readonly #server: Server

  /**
   * `sha512` is the one the manifest names, by default the archive's own. With `hold`, the archive's second half waits
   * for `release`. Served by node:http, which sends the archive's length with a held body as Bun.serve does not.
   */
  private constructor(options: { readonly sha512?: string; readonly hold?: boolean }) {
    const program = join(this.dir, "program")
    mkdirSync(program)
    writeFileSync(join(program, "antigravity"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGY}" "$@"\n`)
    chmodSync(join(program, "antigravity"), 0o755)
    const tar = Bun.spawnSync(["tar", "-czf", join(this.dir, "archive.tar.gz"), "-C", program, "antigravity"])
    if (tar.exitCode !== 0) throw new Error(`tar failed: ${tar.stderr}`)
    const archive = new Uint8Array(readFileSync(join(this.dir, "archive.tar.gz")))
    const sha512 = options.sha512 ?? new Bun.CryptoHasher("sha512").update(archive).digest("hex")
    const held = options.hold ? Promise.withResolvers<void>() : undefined
    this.#held = held
    this.#server = createServer(async (request, response) => {
      const path = new URL(request.url ?? "/", this.base).pathname
      this.requested.push(path)
      if (path === `/manifests/${targetOf()}.json`) {
        response.writeHead(200, { "content-type": "application/json" })
        response.end(JSON.stringify({ version: AGY_VERSION, url: `${this.base}/archive.tar.gz`, sha512 }))
        return
      }
      if (path !== "/archive.tar.gz") {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, { "content-length": String(archive.length) })
      if (held === undefined) {
        response.end(archive)
        return
      }
      const half = Math.floor(archive.length / 2)
      response.write(archive.slice(0, half))
      this.#halfSent.resolve()
      await held.promise
      response.end(archive.slice(half))
    })
  }

  static async start(options: { readonly sha512?: string; readonly hold?: boolean } = {}) {
    const downloads = new FakeAgyDownloads(options)
    await new Promise<void>((listening) => downloads.#server.listen(0, "127.0.0.1", listening))
    return downloads
  }

  get base() {
    const address = this.#server.address()
    return `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`
  }

  /** The address of its manifests, for `ServerOptions.agyManifests`. */
  get manifests() {
    return `${this.base}/manifests`
  }

  /** Resolves once the first half of a held archive is sent. */
  get halfSent() {
    return this.#halfSent.promise
  }

  release() {
    this.#held?.resolve()
  }

  /** A folder for PATH that holds `agy`, the fake. */
  pathWithAgy() {
    const bin = join(this.dir, "bin")
    mkdirSync(bin, { recursive: true })
    symlinkSync(join(this.dir, "program", "antigravity"), join(bin, "agy"))
    return bin
  }

  /** A folder for PATH that holds no agy. */
  pathWithoutAgy() {
    const empty = join(this.dir, "empty")
    mkdirSync(empty, { recursive: true })
    return empty
  }

  async [Symbol.asyncDispose]() {
    this.release()
    this.#server.closeAllConnections()
    await new Promise((closed) => this.#server.close(closed))
    rmSync(this.dir, { recursive: true, force: true })
  }
}
