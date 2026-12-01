// Sigma's own agy: a real server in process, driven as a raw JSON-RPC client, that downloads agy from a fake of
// Google's downloads, whose archive's program is the fake `agy`. Each test's agy provider has a PATH of its own, so the
// machine's own agy is never found.
import { expect, setDefaultTimeout, test } from "bun:test"
import type { InstallState, ProviderSnapshot } from "@sigma/protocol"
import { copyFileSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { FakeAgy } from "./support/agy.ts"
import { AGY_VERSION, FakeAgyDownloads } from "./support/agy-downloads.ts"
import { DEADLINE, deadline, errorTag, RawClient, TEST_TIMEOUT } from "./support/raw.ts"
import {
  idleGrace,
  person,
  runEnds,
  runningServer,
  servingUntilIdle,
  settled,
  stillServing,
  submit,
  tempHome,
  watchView,
} from "./support/server.ts"
import type { Home } from "../src/home.ts"

setDefaultTimeout(TEST_TIMEOUT)

/** A server whose agy provider finds PATH as `path` says, and installs from `downloads`; the probe finds it signed out. */
const serverWith = (agy: FakeAgy, downloads: FakeAgyDownloads, path: string, home?: Home) =>
  runningServer([], {
    agy: { env: { ...agy.options.env, PATH: path } },
    agyManifests: downloads.manifests,
    ...(home === undefined ? {} : { home }),
  })

const agyOf = async (client: RawClient) => {
  const providers = (await client.call("providers/list", {})).result as ReadonlyArray<ProviderSnapshot>
  return providers.find((provider) => provider.id === "agy")!.health
}

/** What the home's runtime folder for agy holds. */
const runtimeOf = (home: Home) => {
  const dir = join(home.runtime, "agy")
  return existsSync(dir) ? readdirSync(dir) : []
}

const ended = (states: ReadonlyArray<InstallState>, phase: InstallState["phase"]) => states.at(-1)?.phase === phase

test("agy-not-installed, agy-install: with no agy on PATH, agy is listed not installed; install/start downloads it, install/watch shows how much has arrived and its end, and agy then runs from the home and is signed out", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start({ hold: true })
  await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy())
  const client = await RawClient.connect(server.home.socket)
  expect(await agyOf(client)).toEqual({
    status: "not_installed",
    message: "agy is not installed",
    canInstall: true,
    canRemove: false,
    checkedAt: expect.any(Number),
  })

  const other = await RawClient.connect(server.home.socket)
  const installs = other.watch<InstallState>("install/watch")
  const started = (await client.call("install/start", { provider: "agy" })).result as InstallState
  expect(started).toEqual({ provider: "agy", install: started.install, phase: "downloading" })
  // Half the archive has arrived, and the rest waits.
  await installs.until((states) => states.some((state) => state.fraction !== undefined && state.fraction < 1))
  const { phase, fraction } = installs.items.at(-1)!
  expect([phase, fraction! > 0 && fraction! < 1]).toEqual(["downloading", true])
  // A second start while it runs gets the same install.
  expect(((await client.call("install/start", { provider: "agy" })).result as InstallState).install).toBe(
    started.install,
  )

  downloads.release()
  await installs.until((states) => ended(states, "succeeded"))
  expect(installs.items.at(-1)).toEqual({
    provider: "agy",
    install: started.install,
    phase: "succeeded",
    message: `agy ${AGY_VERSION}`,
  })
  const order = ["downloading", "verifying", "succeeded"]
  const phases = installs.items.map((state) => state.phase)
  expect(phases, "phases in the order they happen").toEqual(
    phases.toSorted((a, b) => order.indexOf(a) - order.indexOf(b)),
  )
  expect(runtimeOf(server.home)).toEqual(["antigravity"])
  // Only the program sigma installed can answer the probe: PATH has no agy.
  expect(await agyOf(client)).toMatchObject({ status: "signed_out", canInstall: false })

  // Over the program it installed, a start succeeds without a download.
  const again = (await client.call("install/start", { provider: "agy" })).result as InstallState
  await installs.until((states) => states.at(-1)?.install === again.install && ended(states, "succeeded"))
  expect(downloads.requested.filter((path) => path === "/archive.tar.gz")).toHaveLength(1)
  client.close()
  other.close()
})

test("agy-install-path: an agy on PATH wins: it has nothing to install, and install/start succeeds without a download", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start()
  await using server = await serverWith(agy, downloads, downloads.pathWithAgy())
  const client = await RawClient.connect(server.home.socket)
  expect(await agyOf(client)).toMatchObject({ status: "signed_out", canInstall: false })
  const installs = client.watch<InstallState>("install/watch")
  await client.call("install/start", { provider: "agy" })
  await installs.until((states) => ended(states, "succeeded"))
  expect(installs.items.at(-1)).toMatchObject({ phase: "succeeded", message: "agy is installed" })
  expect(downloads.requested).toEqual([])
  expect(runtimeOf(server.home)).toEqual([])
  client.close()
})

test("agy-install-cancel: a download cancelled from another connection ends cancelled for every connection and leaves no program", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start({ hold: true })
  await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy())
  const ada = await RawClient.connect(server.home.socket)
  const bo = await RawClient.connect(server.home.socket)
  const installs = ada.watch<InstallState>("install/watch")
  const started = (await ada.call("install/start", { provider: "agy" })).result as InstallState
  await downloads.halfSent
  expect((await bo.call("install/cancel", { provider: "agy" })).result).toEqual({ accepted: true })
  await installs.until((states) => ended(states, "cancelled"))
  expect(installs.items.at(-1)).toEqual({ provider: "agy", install: started.install, phase: "cancelled" })
  // The cancel answers once what was downloaded is gone.
  expect(runtimeOf(server.home)).toEqual([])
  expect(await agyOf(ada)).toMatchObject({ status: "not_installed", canInstall: true })
  expect((await bo.call("install/cancel", { provider: "agy" })).result).toEqual({ accepted: false })
  ada.close()
  bo.close()
})

test("agy-install-checksum: a download that does not match the manifest's sha512 fails saying so and leaves no program", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start({ sha512: "0".repeat(128) })
  await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy())
  const client = await RawClient.connect(server.home.socket)
  const installs = client.watch<InstallState>("install/watch")
  await client.call("install/start", { provider: "agy" })
  await installs.until((states) => ended(states, "failed"))
  expect(installs.items.at(-1)).toMatchObject({
    phase: "failed",
    message: `the download of agy ${AGY_VERSION} does not match its sha512; nothing was installed`,
  })
  expect(runtimeOf(server.home)).toEqual([])
  expect(await agyOf(client)).toMatchObject({ status: "not_installed", canInstall: true })
  client.close()
})

test("agy-install-restart: an install the server stopped during is failed for every connection of the next server, and left no program", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start({ hold: true })
  const home = tempHome()
  try {
    {
      await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy(), home)
      const client = await RawClient.connect(server.home.socket)
      await client.call("install/start", { provider: "agy" })
      await downloads.halfSent
      client.close()
    }
    await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy(), home)
    const client = await RawClient.connect(server.home.socket)
    const installs = client.watch<InstallState>("install/watch")
    await installs.until((states) => states.length > 0)
    expect(installs.items).toEqual([
      expect.objectContaining({ phase: "failed", message: "the server stopped before this install finished" }),
    ])
    expect(runtimeOf(home)).toEqual([])
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})

test("agy-not-installed: a provider with nothing to install is refused, and an agy whose binary is missing is not installed with nothing to install", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start()
  await using server = await runningServer([], {
    agy: { executable: "/nowhere/agy", env: agy.options.env! },
    agyManifests: downloads.manifests,
  })
  const client = await RawClient.connect(server.home.socket)
  expect(await agyOf(client)).toMatchObject({
    status: "not_installed",
    message: "there is no agy at /nowhere/agy",
    canInstall: false,
  })
  expect(errorTag(await client.call("install/start", { provider: "agy" }))).toBe("CannotInstall")
  expect(errorTag(await client.call("install/start", { provider: "script" }))).toBe("CannotInstall")
  expect(errorTag(await client.call("install/start", { provider: "nope" }))).toBe("UnknownProvider")
  client.close()
})

test("agy-install: an install that cannot write the home's runtime folder ends failed saying why, and a later start tries again", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start()
  const home = tempHome()
  try {
    // A file where the runtime folder goes: sigma cannot make its agy folder there.
    writeFileSync(home.runtime, "")
    await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy(), home)
    const client = await RawClient.connect(server.home.socket)
    const installs = client.watch<InstallState>("install/watch")
    const first = (await client.call("install/start", { provider: "agy" })).result as InstallState
    await installs.until((states) => ended(states, "failed"))
    expect(installs.items.at(-1)).toMatchObject({ install: first.install, message: expect.stringContaining("ENOTDIR") })
    const second = (await client.call("install/start", { provider: "agy" })).result as InstallState
    expect(second.install).not.toBe(first.install)
    await installs.until((states) => states.at(-1)?.install === second.install && ended(states, "failed"))
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})

test("agy-install-remove: install/remove takes away the agy sigma installed, and agy is not installed again; with nothing to remove it succeeds", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start()
  await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy())
  const client = await RawClient.connect(server.home.socket)
  const installs = client.watch<InstallState>("install/watch")
  await client.call("install/start", { provider: "agy" })
  await installs.until((states) => ended(states, "succeeded"))
  expect(await agyOf(client)).toMatchObject({ status: "signed_out", canInstall: false, canRemove: true })

  const removed = (await client.call("install/remove", { provider: "agy" })).result as ProviderSnapshot
  expect(removed.health).toMatchObject({ status: "not_installed", canInstall: true, canRemove: false })
  expect(existsSync(join(server.home.runtime, "agy"))).toBe(false)
  // A conversation's run finds no agy, and says so.
  const conversation = (
    await client.call("conversation/start", { cwd: "/tmp", author: person("ada"), provider: "agy" })
  ).result.conversation as string
  const view = watchView(client, conversation)
  await submit(client, conversation, "hello")
  await view.until(settled(1))
  expect(runEnds(view.seen())).toEqual([{ outcome: "failed", message: "agy is not installed" }])
  // Nothing left to remove.
  expect(((await client.call("install/remove", { provider: "agy" })).result as ProviderSnapshot).health.status).toBe(
    "not_installed",
  )
  // And it installs again.
  await client.call("install/start", { provider: "agy" })
  await installs.until((states) => states.filter((state) => state.phase === "succeeded").length === 2)
  expect(downloads.requested.filter((path) => path.endsWith(".tar.gz"))).toHaveLength(2)
  client.close()
})

test("agy-install-remove, agy-install: every provider sharing the installed agy reports when it is removed and installed again", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start()
  const probe = join(agy.dir, "probe.ndjson")
  copyFileSync(agy.options.env!.FAKE_AGY_PROBE!, probe)
  await using server = await runningServer([], {
    agy: { env: { ...agy.options.env, FAKE_AGY_PROBE: probe, PATH: downloads.pathWithoutAgy() } },
    agyManifests: downloads.manifests,
    config: { providers: { "agy-alt": { driver: "agy" } } },
  })
  const client = await RawClient.connect(server.home.socket)
  const installs = client.watch<InstallState>("install/watch")
  const health = async () => {
    const providers = (await client.call("providers/list", {})).result as ReadonlyArray<ProviderSnapshot>
    return providers.filter((provider) => provider.id === "agy" || provider.id === "agy-alt").map((p) => p.health)
  }
  expect(await health()).toEqual([
    expect.objectContaining({ status: "not_installed", canInstall: true, canRemove: false }),
    expect.objectContaining({ status: "not_installed", canInstall: true, canRemove: false }),
  ])
  await client.call("install/start", { provider: "agy" })
  await installs.until((states) => ended(states, "succeeded"))
  expect(await health()).toEqual([
    expect.objectContaining({ status: "signed_out", canInstall: false, canRemove: true }),
    expect.objectContaining({ status: "signed_out", canInstall: false, canRemove: true }),
  ])

  await client.call("install/remove", { provider: "agy" })
  expect(await health()).toEqual([
    expect.objectContaining({ status: "not_installed", canInstall: true, canRemove: false }),
    expect.objectContaining({ status: "not_installed", canInstall: true, canRemove: false }),
  ])

  const again = (await client.call("install/start", { provider: "agy" })).result as InstallState
  await installs.until((states) => states.at(-1)?.install === again.install && ended(states, "succeeded"))
  expect(await health()).toEqual([
    expect.objectContaining({ status: "signed_out", canInstall: false, canRemove: true }),
    expect.objectContaining({ status: "signed_out", canInstall: false, canRemove: true }),
  ])
  // Another provider is not read between removal and reinstall. The newly installed agy now reports signed in.
  await client.call("install/remove", { provider: "agy" })
  copyFileSync(join(import.meta.dir, "../../../fixtures/agy/models.ndjson"), probe)
  const replaced = (await client.call("install/start", { provider: "agy" })).result as InstallState
  await installs.until((states) => states.at(-1)?.install === replaced.install && ended(states, "succeeded"))
  expect(await health()).toEqual([
    expect.objectContaining({ status: "ready", canInstall: false, canRemove: true }),
    expect.objectContaining({ status: "ready", canInstall: false, canRemove: true }),
  ])
  client.close()
})

test("agy-install-remove: install/remove is refused while agy is being installed, and for a provider sigma installs nothing for", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start({ hold: true })
  await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy())
  const client = await RawClient.connect(server.home.socket)
  const installs = client.watch<InstallState>("install/watch")
  await client.call("install/start", { provider: "agy" })
  await installs.until((states) => states.some((state) => state.fraction !== undefined))
  const refused = await client.call("install/remove", { provider: "agy" })
  expect(refused.error!.data.find((each) => each._tag === "Fail")!.error as unknown).toEqual({
    _tag: "CannotInstall",
    provider: "agy",
    message: "agy is being installed; cancel the install or wait for it to end",
  })
  expect(errorTag(await client.call("install/remove", { provider: "script" }))).toBe("CannotInstall")
  expect(errorTag(await client.call("install/remove", { provider: "nope" }))).toBe("UnknownProvider")
  await client.call("install/cancel", { provider: "agy" })
  await installs.until((states) => ended(states, "cancelled"))
  expect(((await client.call("install/remove", { provider: "agy" })).result as ProviderSnapshot).health.status).toBe(
    "not_installed",
  )
  client.close()
})

test("agy-install-remove: install/remove leaves an agy on PATH, which agy goes on running", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start()
  const home = tempHome()
  try {
    {
      await using server = await serverWith(agy, downloads, downloads.pathWithoutAgy(), home)
      const client = await RawClient.connect(server.home.socket)
      const installs = client.watch<InstallState>("install/watch")
      await client.call("install/start", { provider: "agy" })
      await installs.until((states) => ended(states, "succeeded"))
      client.close()
    }
    // agy came to PATH since sigma installed its own.
    await using server = await serverWith(agy, downloads, downloads.pathWithAgy(), home)
    const client = await RawClient.connect(server.home.socket)
    expect(await agyOf(client)).toMatchObject({ status: "signed_out", canInstall: false, canRemove: true })
    const removed = (await client.call("install/remove", { provider: "agy" })).result as ProviderSnapshot
    expect(removed.health).toMatchObject({ status: "signed_out", canRemove: false })
    expect(runtimeOf(home)).toEqual([])
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})

test("server-idle-exit, agy-install: an install keeps the server up after its client leaves, past the idle grace, until it ends", async () => {
  using agy = new FakeAgy("signed_out", "models_signed_out")
  await using downloads = await FakeAgyDownloads.start({ hold: true })
  const home = tempHome()
  try {
    const grace = idleGrace()
    const options = {
      agy: { env: { ...agy.options.env, PATH: downloads.pathWithoutAgy() } },
      agyManifests: downloads.manifests,
    }
    const served = await deadline(
      servingUntilIdle(home, "1 hour", [], { ...options, idleClock: grace.clock }),
      DEADLINE,
      "server listening",
    )
    let client = await RawClient.connect(home.socket)
    // No watch: only the install keeps the server up once the client goes.
    await client.call("install/start", { provider: "agy" })
    await downloads.halfSent
    client.close()
    grace.pass()
    await stillServing(home)
    downloads.release()
    await deadline(served.exited, DEADLINE, "server exit")

    // A server that went idle mid-install would have left it failed, and no agy.
    await using again = await runningServer([], { ...options, home })
    client = await RawClient.connect(again.home.socket)
    const installs = client.watch<InstallState>("install/watch")
    await installs.until((states) => states.length > 0)
    expect(installs.items.at(-1)).toMatchObject({ phase: "succeeded", message: `agy ${AGY_VERSION}` })
    expect(runtimeOf(home)).toEqual(["antigravity"])
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})
