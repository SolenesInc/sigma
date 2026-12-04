// A home's providers: a real server in process, driven as a raw JSON-RPC client
// over its socket, with ChatGPT and Claude Code played by their fakes.
import { expect, setDefaultTimeout, test } from "bun:test"
import { authEnded, ProviderSnapshot, type AuthState, type ProviderModels } from "@sigma/protocol"
import { Schema } from "effect"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { FakeClaude } from "./support/claude.ts"
import { accessToken, ACCOUNT, CLIENT, EMAIL, FakeOpenAi, matches, SHIPPED_MODEL, signIn } from "./support/openai.ts"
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
  watchView,
  tempHome,
} from "./support/server.ts"

setDefaultTimeout(TEST_TIMEOUT)

const startWith = async (client: RawClient, ask: Record<string, string> = {}) => {
  const reply = await client.call("conversation/start", { author: person("ada"), cwd: "/work", ...ask })
  return reply.result as { conversation: string; model: unknown }
}

const modelOf = async (client: RawClient, ask: Record<string, string> = {}) => (await startWith(client, ask)).model

/** The model the conversation's agent runs, as every client's view shows it. */
const agentOf = async (client: RawClient, conversation: string) => {
  const view = watchView(client, conversation)
  await view.until(() => true)
  const { model, thinkingLevel } = view.view().docs["pi.agent"] as { model: unknown; thinkingLevel: unknown }
  return { model, thinkingLevel }
}

const listed = async (client: RawClient) =>
  (await client.call("providers/list", {})).result as ReadonlyArray<ProviderSnapshot>

test("provider-config, provider-name, signin-status, model-list, ephemeral-listed: two instances of one provider each list, under their names, and report their health and their models", async () => {
  using claude = new FakeClaude("models")
  // Its own fake, through the instance's env: each Claude provider probes its own Claude Code.
  using alt = new FakeClaude("models")
  await using fake = new FakeOpenAi()
  // ChatGPT is down when asked for its models.
  fake.modelList = undefined
  await using server = await runningServer([], {
    openai: fake.options(),
    claude: claude.options,
    config: {
      default_model: { provider: "openai-work", model: "gpt-5.5", effort: "high" },
      providers: {
        "openai-work": { driver: "openai" },
        "claude-alt": { driver: "claude", name: "Claude at work", env: alt.options.env! },
      },
    },
  })
  await signIn(server.home)
  const client = await RawClient.connect(server.home.socket)

  const providers = await listed(client)
  expect(
    providers.map(({ id, name, driver, signIn, health, ephemeral }) => ({
      id,
      name,
      driver,
      signIn,
      status: health.status,
      ephemeral,
    })),
  ).toEqual([
    { id: "script", name: "Script", driver: "script", signIn: [], status: "ready", ephemeral: true },
    { id: "claude", name: "Claude", driver: "claude", signIn: ["terminal"], status: "ready", ephemeral: true },
    { id: "openai", name: "ChatGPT", driver: "openai", signIn: ["browser"], status: "ready", ephemeral: true },
    { id: "agy", name: "agy", driver: "agy", signIn: ["paste_code"], status: "ready", ephemeral: false },
    // An instance the config does not name takes its driver's name.
    {
      id: "openai-work",
      name: "ChatGPT",
      driver: "openai",
      signIn: ["browser"],
      status: "signed_out",
      ephemeral: true,
    },
    {
      id: "claude-alt",
      name: "Claude at work",
      driver: "claude",
      signIn: ["terminal"],
      status: "ready",
      ephemeral: true,
    },
  ])
  const health = (id: string) => providers.find((provider) => provider.id === id)!.health
  expect(health("openai").account).toBe(`${EMAIL} · ChatGPT Plus`)
  expect(health("openai-work").message).toBe("not signed in to ChatGPT")
  expect([health("claude").account, health("claude-alt").account]).toEqual([
    "person@example.com · Claude Max",
    "person@example.com · Claude Max",
  ])

  const models = (await client.call("models/list", {})).result as ReadonlyArray<ProviderModels>
  expect(models.map((list) => [list.provider, list.defaultModel])).toEqual([
    ["script", "script"],
    ["claude", undefined],
    // ChatGPT can't be reached here, so the default is the first of the list sigma ships.
    ["openai", SHIPPED_MODEL],
    // agy's own default, the model a session it opens starts on.
    ["agy", "gemini-4-neon"],
    ["openai-work", SHIPPED_MODEL],
    ["claude-alt", undefined],
  ])
  const modelIds = (provider: string) => models.find((list) => list.provider === provider)!.models.map((m) => m.id)
  expect(modelIds("openai-work")).toEqual(modelIds("openai"))
  expect(modelIds("claude-alt")).toEqual(modelIds("claude"))
  expect(modelIds("claude")).toEqual(["sonnet", "fable", "opus", "haiku"])

  // A conversation that names no provider takes the home's default_model, on the instance it names.
  const started = await startWith(client)
  expect(started.model).toEqual({ provider: "openai-work", model: "gpt-5.5", effort: "high" })
  expect(await agentOf(client, started.conversation)).toEqual({
    model: { provider: "openai-work", modelId: "gpt-5.5" },
    thinkingLevel: "high",
  })
  client.close()
})

test("ephemeral-listed: a client reads the providers of a server from before ephemeral was listed", () => {
  const older = {
    id: "openai",
    driver: "openai",
    signIn: ["browser"],
    health: { status: "signed_out", checkedAt: 0 },
  } as const
  expect(Schema.decodeUnknownSync(ProviderSnapshot)(older)).toEqual(older)
})

test("model-default: a new conversation takes the project's default model, else the home's, else the one chosen last, across a restart", async () => {
  const project = mkdtempSync("/tmp/sigma-work-")
  const inside = `${project}/src`
  await Bun.write(`${project}/.sigma/config.toml`, 'default_model = { provider = "script", effort = "low" }\n')
  await Bun.write(`${inside}/keep`, "")
  const home = tempHome()
  try {
    {
      await using server = await runningServer([], {
        home,
        config: { default_model: { provider: "openai", model: "gpt-test" } },
      })
      const client = await RawClient.connect(server.home.socket)
      expect(await modelOf(client, { cwd: inside })).toEqual({ provider: "script", model: "script", effort: "low" })
      expect(await modelOf(client)).toEqual({ provider: "openai", model: "gpt-test" })
      expect(await modelOf(client, { model: "gpt-other" })).toEqual({ provider: "openai", model: "gpt-other" })
      client.close()
    }
    {
      await using server = await runningServer([], { home })
      const client = await RawClient.connect(server.home.socket)
      await startWith(client, { provider: "claude", model: "opus" })
      expect(await modelOf(client)).toEqual({ provider: "claude", model: "opus" })
      client.close()
    }
    await using server = await runningServer([], { home })
    const client = await RawClient.connect(server.home.socket)
    expect(await modelOf(client)).toEqual({ provider: "claude", model: "opus" })
    client.close()
  } finally {
    rmSync(project, { recursive: true, force: true })
    rmSync(home.dir, { recursive: true, force: true })
  }
})

test("provider-unknown, model-flags: a conversation starts on the model and effort it names, and sigma refuses a provider or effort it does not have", async () => {
  await using server = await runningServer()
  const client = await RawClient.connect(server.home.socket)

  const started = await startWith(client, { provider: "script", effort: "low" })
  expect(started.model).toEqual({ provider: "script", model: "script", effort: "low" })
  expect(await agentOf(client, started.conversation)).toEqual({
    model: { provider: "script", modelId: "script" },
    thinkingLevel: "low",
  })

  expect(
    errorTag(await client.call("conversation/start", { author: person("ada"), cwd: "/work", provider: "nope" })),
  ).toBe("UnknownProvider")
  const loud = await client.call("conversation/start", { author: person("ada"), cwd: "/work", effort: "loud" })
  expect(errorTag(loud)).toBe("UnknownEffort")
  expect(loud.error?.data[0]?.error).toMatchObject({
    effort: "loud",
    efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
  })
  client.close()
})

test("signin-paste, signout: one instance signs in and out on its own, and every connection sees it", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("work", 3600)
  await using server = await runningServer([], {
    openai: fake.options(),
    config: { providers: { "openai-work": { driver: "openai" } } },
  })
  const client = await RawClient.connect(server.home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  const status = async (id: string) => (await listed(client)).find((provider) => provider.id === id)!.health.status

  const { flow } = (await client.call("auth/start", { provider: "openai-work" })).result as AuthState
  await auth.until((states) => states.some((state) => state.phase === "waiting"))
  const waiting = auth.items.find((state) => state.phase === "waiting")!
  expect(waiting.interaction?._tag).toBe("browser")
  await client.call("auth/respond", {
    provider: "openai-work",
    flow,
    response: { _tag: "callback", url: allowed(waiting, "work-code").toString() },
  })
  await auth.until((states) => states.some((state) => state.phase === "succeeded"))
  expect(auth.items.at(-1)).toMatchObject({ provider: "openai-work", message: `${EMAIL} · ChatGPT Plus` })
  expect(existsSync(`${server.home.dir}/auth/openai-work.json`)).toBe(true)
  expect(existsSync(`${server.home.dir}/auth/openai.json`)).toBe(false)
  expect([await status("openai-work"), await status("openai")]).toEqual(["ready", "signed_out"])

  const other = await RawClient.connect(server.home.socket)
  const after = (await other.call("auth/logout", { provider: "openai-work" })).result as ProviderSnapshot
  other.close()
  await auth.until((states) => states.at(-1)?.phase === "signed_out")
  expect(after.health.status).toBe("signed_out")
  expect(auth.items.at(-1)).toMatchObject({ provider: "openai-work", phase: "signed_out" })
  // Signed out, sigma keeps the client ChatGPT issued, for the next sign-in.
  expect(JSON.parse(readFileSync(`${server.home.dir}/auth/openai-work.json`, "utf8"))).toEqual({
    client_id: CLIENT,
    email: EMAIL,
  })

  expect(
    errorTag(await client.call("auth/start", { provider: "script" })),
    "a provider with nothing to sign in to",
  ).toBe("CannotSignIn")
  client.close()
})

test("signin-cancel: a sign-in cancelled from another connection ends cancelled for every connection, and an answer to it after is not taken", async () => {
  using claude = new FakeClaude("terminal_sign_in")
  await using server = await runningServer([], { claude: claude.options })
  const ada = await RawClient.connect(server.home.socket)
  const bo = await RawClient.connect(server.home.socket)
  const watchers = [ada.watch<AuthState>("auth/watch"), bo.watch<AuthState>("auth/watch")]
  const started = (await ada.call("auth/start", { provider: "claude" })).result as AuthState
  const flow = (state: AuthState) => state.flow === started.flow
  await watchers[1]!.until((states) => states.some((state) => flow(state) && state.phase === "waiting"))
  expect((await bo.call("auth/cancel", { provider: "claude", flow: started.flow })).result).toEqual({ accepted: true })
  for (const auth of watchers)
    await auth.until((states) => states.some((state) => flow(state) && state.phase === "cancelled"))
  const late = await ada.call("auth/respond", {
    provider: "claude",
    flow: started.flow,
    response: { _tag: "terminal_exited", success: true },
  })
  expect(late.result).toEqual({ accepted: false })
  expect((await listed(ada)).find((provider) => provider.id === "claude")!.health.status).toBe("signed_out")
  ada.close()
  bo.close()
})

test("provider-binary: a Claude provider whose binary is missing is unavailable, saying where it looked", async () => {
  const missing = "/tmp/sigma-no-claude-here"
  await using server = await runningServer([], {
    config: { providers: { "claude-gone": { driver: "claude", binary: missing } } },
  })
  const client = await RawClient.connect(server.home.socket)
  const gone = (await listed(client)).find((provider) => provider.id === "claude-gone")!.health
  client.close()
  expect(gone.status).toBe("unavailable")
  expect(gone.message).toContain(missing)
  expect(gone.message).toEndWith("; install Claude Code or set its binary")
})

test("signin-shared: a sign-in the server stopped during is failed for every connection of the next server", async () => {
  await using fake = new FakeOpenAi()
  const home = tempHome()
  let flow: string
  let starter: RawClient
  {
    await using server = await runningServer([], { home, openai: fake.options() })
    starter = await RawClient.connect(server.home.socket)
    const auth = starter.watch<AuthState>("auth/watch")
    flow = ((await starter.call("auth/start", { provider: "openai" })).result as AuthState).flow
    await auth.until((states) => states.some((state) => state.phase === "waiting"))
  }
  // Closed after the server stops, so the stop is what ends the sign-in.
  starter.close()
  await using server = await runningServer([], { home, openai: fake.options() })
  const client = await RawClient.connect(server.home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  await auth.until((states) => states.length > 0)
  expect(auth.items).toEqual([
    { provider: "openai", flow, phase: "failed", message: "the server stopped before this sign-in finished" },
  ])
  const late = await client.call("auth/respond", {
    provider: "openai",
    flow,
    response: { _tag: "callback", url: "http://127.0.0.1:1/auth/callback?code=x" },
  })
  expect(late.result).toEqual({ accepted: false })
  client.close()
  rmSync(home.dir, { recursive: true, force: true })
})

const browserCallback = (state: AuthState) => {
  if (state.interaction?._tag !== "browser") throw new Error(`not a browser sign-in: ${JSON.stringify(state)}`)
  const asked = new URL(state.interaction.url)
  const answer = new URL(asked.searchParams.get("redirect_uri")!)
  answer.hostname = "127.0.0.1"
  return { answer, state: asked.searchParams.get("state")! }
}

/** The address the browser ends on once the person allows the sign-in, carrying `code`. */
const allowed = (state: AuthState, code: string) => {
  const { answer, state: expected } = browserCallback(state)
  answer.search = new URLSearchParams({ code, state: expected, client_id: CLIENT }).toString()
  return answer
}

const openai = async (client: RawClient) => (await listed(client)).find((provider) => provider.id === "openai")!

test("signin-browser, openai-sign-in: signing in through a browser saves the tokens for this user only and names the account", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("first", 3600)
  await using server = await runningServer([], { openai: fake.options() })
  const client = await RawClient.connect(server.home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  const before = await openai(client)
  expect(before.health.status).toBe("signed_out")

  await client.call("auth/start", { provider: "openai" })
  await auth.until((states) => states.some((state) => state.phase === "waiting"))
  const waiting = auth.items.find((state) => state.phase === "waiting")!
  const asked = new URL((waiting.interaction as { url: string }).url)
  // OpenAI's documented flow for open-source apps: a first sign-in registers sigma under its own name.
  expect(asked.origin + asked.pathname).toBe(`${fake.base}/api/accounts/authorize`)
  expect(Object.fromEntries(asked.searchParams)).toMatchObject({
    client_id: "dynamic_agent_client",
    agent_name_hint: "Sigma",
    ext_agent_host_id: expect.stringMatching(/^urn:uuid:[0-9a-f-]{36}$/),
    response_type: "code",
    scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    resource: "https://api.openai.com/v1",
    code_challenge_method: "S256",
  })
  expect(new URL(asked.searchParams.get("redirect_uri")!).hostname).toBe("127.0.0.1")
  expect((await fetch(allowed(waiting, "the-code"))).status).toBe(200)
  await auth.until((states) => states.at(-1)?.phase === "succeeded")
  expect(auth.items.at(-1)).toMatchObject({ provider: "openai", message: `${EMAIL} · ChatGPT Plus` })

  const exchange = new URLSearchParams(
    fake.received.find((request) => request.path === "/api/accounts/oauth/token")!.body,
  )
  expect(exchange.get("code")).toBe("the-code")
  expect(exchange.get("client_id"), "the client ChatGPT issued, not the one a first sign-in asks as").toBe(CLIENT)
  expect(exchange.get("resource")).toBe("https://api.openai.com/v1")
  expect(new Bun.CryptoHasher("sha256").update(exchange.get("code_verifier")!).digest("base64url")).toBe(
    asked.searchParams.get("code_challenge")!,
  )
  expect(statSync(join(server.home.dir, "auth", "openai.json")).mode & 0o777).toBe(0o600)
  expect((await openai(client)).health).toMatchObject({ status: "ready", account: `${EMAIL} · ChatGPT Plus` })
  client.close()
})

test("server-idle-exit, signin-browser: a sign-in keeps the server up past the idle grace while the connection that started it stays open, though no client watches, until it ends", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("first", 3600)
  const home = tempHome()
  const grace = idleGrace()
  const served = await deadline(
    servingUntilIdle(home, "1 hour", [], { openai: fake.options(), idleClock: grace.clock }),
    DEADLINE,
    "server listening",
  )
  const starter = await RawClient.connect(home.socket)
  let client = await RawClient.connect(home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  await starter.call("auth/start", { provider: "openai" })
  await auth.until((states) => states.some((state) => state.phase === "waiting"))
  const waiting = auth.items.find((state) => state.phase === "waiting")!
  // The starter watches nothing, so only the sign-in keeps the server up once the watcher goes.
  client.close()
  grace.pass()
  await stillServing(home)
  expect((await fetch(allowed(waiting, "the-code"))).status).toBe(200)
  await deadline(served.exited, DEADLINE, "server exit")
  starter.close()

  // A server that went idle mid-sign-in would have left it failed, and no tokens.
  await using again = await runningServer([], { home, openai: fake.options() })
  client = await RawClient.connect(again.home.socket)
  const after = client.watch<AuthState>("auth/watch")
  await after.until((states) => states.length > 0)
  expect(after.items.at(-1)).toMatchObject({ provider: "openai", phase: "succeeded" })
  client.close()
  rmSync(home.dir, { recursive: true, force: true })
})

test("signin-abandoned, server-idle-exit: a sign-in ends cancelled for every client once the connections that started it have all closed, and lets the server exit", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("first", 3600)
  const home = tempHome()
  const grace = idleGrace()
  const served = await deadline(
    servingUntilIdle(home, "1 hour", [], { openai: fake.options(), idleClock: grace.clock }),
    DEADLINE,
    "server listening",
  )
  const watcher = await RawClient.connect(home.socket)
  const auth = watcher.watch<AuthState>("auth/watch")
  const waitingOf = async (flow: string) => {
    await auth.until((states) => states.some((state) => state.flow === flow && state.phase === "waiting"))
    return auth.items.find((state) => state.flow === flow && state.phase === "waiting")!
  }

  // Two clients start the same sign-in; it lasts while either is connected.
  const first = await RawClient.connect(home.socket)
  const second = await RawClient.connect(home.socket)
  const shared = ((await first.call("auth/start", { provider: "openai" })).result as AuthState).flow
  expect(((await second.call("auth/start", { provider: "openai" })).result as AuthState).flow).toBe(shared)
  const waiting = await waitingOf(shared)
  first.close()
  expect((await fetch(allowed(waiting, "the-code"))).status).toBe(200)
  await auth.until((states) => states.some((state) => state.flow === shared && authEnded(state.phase)))
  expect(auth.items.filter((state) => state.flow === shared).at(-1)!.phase).toBe("succeeded")
  second.close()

  // A sign-in whose client went, as a client that crashed or restarted does, is cancelled for everyone.
  const leaving = await RawClient.connect(home.socket)
  const abandoned = ((await leaving.call("auth/start", { provider: "openai" })).result as AuthState).flow
  await waitingOf(abandoned)
  leaving.close()
  await auth.until((states) => states.some((state) => state.flow === abandoned && authEnded(state.phase)))
  expect(auth.items.filter((state) => state.flow === abandoned).at(-1)).toEqual({
    provider: "openai",
    flow: abandoned,
    phase: "cancelled",
  })
  const late = await watcher.call("auth/respond", {
    provider: "openai",
    flow: abandoned,
    response: { _tag: "callback", url: "http://127.0.0.1:1/auth/callback?code=x" },
  })
  expect(late.result).toEqual({ accepted: false })

  // Nothing holds the server once its last watcher goes.
  watcher.close()
  grace.pass()
  await deadline(served.exited, DEADLINE, "server exit")
  rmSync(home.dir, { recursive: true, force: true })
})

test("signin-paste: the address a browser on another machine ends on, pasted back, finishes the sign-in; one from another sign-in or cut short is refused, saying why, and an answer of another kind is refused", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("first", 3600)
  await using server = await runningServer([], { openai: fake.options() })
  const client = await RawClient.connect(server.home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  const { flow } = (await client.call("auth/start", { provider: "openai", method: "browser" })).result as AuthState
  await auth.until((states) => states.some((state) => state.phase === "waiting"))
  const waiting = auth.items.find((state) => state.phase === "waiting")!

  // A browser sign-in takes the address, not a code: the caller hears nothing took it.
  const code = await client.call("auth/respond", { provider: "openai", flow, response: { _tag: "code", text: "x" } })
  expect(code.result).toEqual({ accepted: false })
  // An address left from an earlier try carries that try's state.
  const earlier = allowed(waiting, "earlier-code")
  earlier.searchParams.set("state", "an-earlier-sign-in")
  const stale = await client.call("auth/respond", {
    provider: "openai",
    flow,
    response: { _tag: "callback", url: earlier.toString() },
  })
  expect(stale.result).toEqual({
    accepted: false,
    message: "That address is from another sign-in; open the link again and paste the address it ends on",
  })
  // An address cut short before its state is told apart from another sign-in's.
  const cut = await client.call("auth/respond", {
    provider: "openai",
    flow,
    response: { _tag: "callback", url: allowed(waiting, "cut-code").toString().split("&state=")[0]! },
  })
  expect(cut.result).toEqual({
    accepted: false,
    message: "That is not the address the sign-in ends on; paste the whole http://127.0.0.1 address",
  })
  const answered = await client.call("auth/respond", {
    provider: "openai",
    flow,
    response: { _tag: "callback", url: allowed(waiting, "pasted-code").toString() },
  })
  expect(answered.result).toEqual({ accepted: true })
  await auth.until((states) => states.at(-1)?.phase === "succeeded")
  const exchange = new URLSearchParams(
    fake.received.find((request) => request.path === "/api/accounts/oauth/token")!.body,
  )
  expect(exchange.get("code")).toBe("pasted-code")
  expect((await openai(client)).health.status).toBe("ready")
  client.close()
})

test("openai-sign-in, signout: signing out ends the sign-in at ChatGPT and keeps sigma's registration, so the next sign-in asks as the client ChatGPT issued, for the same account", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("first", 3600)
  fake.issueTokens("again", 3600)
  await using server = await runningServer([], { openai: fake.options() })
  const client = await RawClient.connect(server.home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  const signInOnce = async (answer: (state: AuthState) => URL) => {
    const { flow } = (await client.call("auth/start", { provider: "openai" })).result as AuthState
    await auth.until((states) => states.some((state) => state.flow === flow && state.phase === "waiting"))
    const waiting = auth.items.find((state) => state.flow === flow && state.phase === "waiting")!
    expect((await fetch(answer(waiting))).status).toBe(200)
    await auth.until((states) => states.some((state) => state.flow === flow && state.phase === "succeeded"))
    return new URL((waiting.interaction as { url: string }).url).searchParams
  }
  const first = await signInOnce((state) => allowed(state, "first-code"))

  const path = join(server.home.dir, "auth", "openai.json")
  await client.call("auth/logout", { provider: "openai" })
  const revoke = fake.received.find((request) => request.path === "/api/accounts/oauth/revoke")!
  expect(Object.fromEntries(new URLSearchParams(revoke.body))).toEqual({
    token: "first-refresh",
    token_type_hint: "refresh_token",
    client_id: CLIENT,
  })
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ client_id: CLIENT, email: EMAIL })
  expect((await openai(client)).health).toMatchObject({ status: "signed_out", message: "not signed in to ChatGPT" })

  // A reauthorization's answer may leave out the client: the registered one is used.
  const second = await signInOnce((state) => {
    const answer = allowed(state, "second-code")
    answer.searchParams.delete("client_id")
    return answer
  })
  expect(Object.fromEntries(second)).toMatchObject({ client_id: CLIENT, login_hint: EMAIL })
  expect(second.has("agent_name_hint")).toBe(false)
  expect(second.get("ext_agent_host_id"), "the same machine, the same host id").toBe(first.get("ext_agent_host_id"))
  const exchanges = fake.received.filter((request) => request.path === "/api/accounts/oauth/token")
  expect(exchanges.map((request) => new URLSearchParams(request.body).get("client_id"))).toEqual([CLIENT, CLIENT])
  expect((await openai(client)).health).toMatchObject({ status: "ready" })
  client.close()
})

test("openai-sign-in, signout: a sign-in ChatGPT answers for another client, as for another account, keeps that client, and signing out twice forgets it, so the next sign-in registers anew", async () => {
  await using fake = new FakeOpenAi()
  fake.issueTokens("first", 3600)
  fake.issueTokens("other", 3600)
  await using server = await runningServer([], { openai: fake.options() })
  const client = await RawClient.connect(server.home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  const signInOnce = async (answer: (state: AuthState) => URL) => {
    const { flow } = (await client.call("auth/start", { provider: "openai" })).result as AuthState
    await auth.until((states) => states.some((state) => state.flow === flow && state.phase === "waiting"))
    const waiting = auth.items.find((state) => state.flow === flow && state.phase === "waiting")!
    const asked = new URL((waiting.interaction as { url: string }).url).searchParams
    if ((await fetch(answer(waiting))).status !== 200) return asked
    await auth.until((states) => states.some((state) => state.flow === flow && state.phase === "succeeded"))
    return asked
  }
  await signInOnce((state) => allowed(state, "first-code"))
  const path = join(server.home.dir, "auth", "openai.json")
  await client.call("auth/logout", { provider: "openai" })

  const other = await signInOnce((state) => {
    const answer = allowed(state, "other-code")
    answer.searchParams.set("client_id", "oaiapp_other")
    return answer
  })
  expect(other.get("client_id")).toBe(CLIENT)
  const exchanges = fake.received.filter((request) => request.path === "/api/accounts/oauth/token")
  expect(new URLSearchParams(exchanges.at(-1)!.body).get("client_id")).toBe("oaiapp_other")
  expect(JSON.parse(readFileSync(path, "utf8")).client_id).toBe("oaiapp_other")

  await client.call("auth/logout", { provider: "openai" })
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ client_id: "oaiapp_other", email: EMAIL })
  await client.call("auth/logout", { provider: "openai" })
  expect(existsSync(path)).toBe(false)
  const fresh = await signInOnce((state) => allowed(state, "unused"))
  expect(Object.fromEntries(fresh)).toMatchObject({ client_id: "dynamic_agent_client", agent_name_hint: "Sigma" })
  client.close()
})

test("openai-sign-in, signin-signed-out-end: a sign-in saved as the Codex CLI, before sigma registered, reads as signed out, and a run on it says to sign in again", async () => {
  await using fake = new FakeOpenAi()
  await using server = await runningServer([], { openai: fake.options() })
  const path = join(server.home.dir, "auth", "openai.json")
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(
    path,
    JSON.stringify({
      access_token: accessToken("old"),
      refresh_token: "old",
      expires_at_ms: Date.now() + 3_600_000,
      account_id: ACCOUNT,
    }),
  )
  const client = await RawClient.connect(server.home.socket)
  expect((await openai(client)).health.status).toBe("signed_out")
  const conversation = (
    await client.call("conversation/start", { author: person("ada"), cwd: "/work", provider: "openai" })
  ).result.conversation as string
  const view = watchView(client, conversation)
  await submit(client, conversation, "hello")
  await view.until(settled(1))
  expect(runEnds(view.seen())).toEqual([
    {
      outcome: "failed",
      message: `${path} is a sign-in from before sigma registered with ChatGPT; sign in again`,
      reason: "signed_out",
      provider: "openai",
    },
  ])
  expect(fake.responses()).toHaveLength(0)
  client.close()
})

const modelList = (slug: string) => ({
  models: [
    {
      slug,
      display_name: slug.toUpperCase(),
      visibility: "list",
      priority: 1,
      default_reasoning_level: "medium",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
      context_window: 272000,
    },
    { slug: "hidden", visibility: "hide", priority: 0 },
  ],
})

const openAiModels = async (client: RawClient) =>
  ((await client.call("models/list", {})).result as ReadonlyArray<ProviderModels>).find(
    (list) => list.provider === "openai",
  )!

test("openai-models: OpenAI's models come from ChatGPT, and the saved list answers when ChatGPT can't", async () => {
  await using fake = new FakeOpenAi()
  fake.modelList = modelList("gpt-test")
  const home = tempHome()
  try {
    {
      await using server = await runningServer([], { home, openai: fake.options() })
      await signIn(server.home)
      const client = await RawClient.connect(server.home.socket)
      const models = await openAiModels(client)
      client.close()
      expect(models).toEqual({
        provider: "openai",
        defaultModel: "gpt-test",
        models: [
          {
            id: "gpt-test",
            name: "GPT-TEST",
            efforts: ["low", "medium", "high"],
            defaultEffort: "medium",
            contextWindow: 272000,
          },
        ],
      })
    }
    fake.modelList = undefined
    await using server = await runningServer([], { home, openai: fake.options() })
    const client = await RawClient.connect(server.home.socket)
    expect((await openAiModels(client)).models.map((model) => model.id)).toEqual(["gpt-test"])
    client.close()
  } finally {
    rmSync(home.dir, { recursive: true, force: true })
  }
})

// As ChatGPT sent it on 2026-11-19, trimmed to the fields that order it: hidden models among the listed ones, best
// first by priority, and none of them offered sigma's tools directly in the recording, so tool_mode is left out.
const accountModels = {
  models: [
    { slug: "gpt-6.1-sol", visibility: "list", priority: 3 },
    { slug: "gpt-reserve", visibility: "hide", priority: 0 },
    { slug: "gpt-6.1-terra", visibility: "list", priority: 1 },
    { slug: "codex-auto-review", visibility: "hide", priority: 10 },
  ],
}

test("openai-default-model: a conversation that names no model starts on the first model the account lists, and ChatGPT is asked for it", async () => {
  await using fake = new FakeOpenAi()
  const [recorded] = fake.play("text_answer")
  fake.modelList = accountModels
  await using server = await runningServer([], { openai: fake.options() })
  await signIn(server.home)
  const client = await RawClient.connect(server.home.socket)
  const started = await startWith(client, { provider: "openai" })
  expect(started.model).toEqual({ provider: "openai", model: "gpt-6.1-terra" })
  expect((await openAiModels(client)).defaultModel).toBe("gpt-6.1-terra")
  const view = watchView(client, started.conversation)
  await submit(client, started.conversation, "hello")
  await view.until(settled(1))
  // The recording was made on gpt-5.5; the request is the same on the account's default.
  const sent = JSON.parse(fake.responses()[0]!.body)
  const expected = { ...(recorded as object), model: "gpt-6.1-terra" }
  if (!matches(sent, expected)) expect(sent).toEqual(expected)
  client.close()
})

test("openai-default-model: a conversation started while ChatGPT is still being asked for its models waits for the account's list", async () => {
  await using fake = new FakeOpenAi()
  fake.modelList = accountModels
  const answer = Promise.withResolvers<void>()
  fake.modelsHeld = answer.promise
  await using server = await runningServer([], { openai: fake.options() })
  await signIn(server.home)
  const client = await RawClient.connect(server.home.socket)
  const listing = client.call("models/list", {})
  await fake.modelsAsked.promise
  const starting = startWith(client, { provider: "openai" })
  // The reply to a later call means the server has taken the start.
  await listed(client)
  answer.resolve()
  expect((await starting).model).toEqual({ provider: "openai", model: "gpt-6.1-terra" })
  await listing
  client.close()
})

test("signin-refused: an answer for another sign-in is turned away, and a sign-in the browser refused fails saying why", async () => {
  await using fake = new FakeOpenAi()
  await using server = await runningServer([], { openai: fake.options() })
  const client = await RawClient.connect(server.home.socket)
  const auth = client.watch<AuthState>("auth/watch")
  await client.call("auth/start", { provider: "openai" })
  await auth.until((states) => states.some((state) => state.phase === "waiting"))
  const { answer, state } = browserCallback(auth.items.find((item) => item.phase === "waiting")!)
  const stranger = new URL(answer)
  stranger.search = new URLSearchParams({ code: "forged", state: "not-the-state" }).toString()
  expect((await fetch(stranger)).status).toBe(400)
  const refused = new URL(answer)
  refused.search = new URLSearchParams({ state, error: "access_denied", error_description: "no thanks" }).toString()
  expect((await fetch(refused)).status).toBe(400)
  await auth.until((states) => states.at(-1)?.phase === "failed")
  expect(auth.items.at(-1)).toMatchObject({ provider: "openai", message: "ChatGPT refused the sign-in: no thanks" })
  expect(fake.received.filter((request) => request.path === "/api/accounts/oauth/token")).toHaveLength(0)
  client.close()
})

test("signin-cannot: sigma refuses to sign in to a provider it does not have, one with nothing to sign in to, and a way the provider does not offer", async () => {
  await using fake = new FakeOpenAi()
  await using server = await runningServer([], { openai: fake.options() })
  const client = await RawClient.connect(server.home.socket)
  const unknown = await client.call("auth/start", { provider: "nowhere" })
  expect(errorTag(unknown)).toBe("UnknownProvider")
  const script = await client.call("auth/start", { provider: "script" })
  expect(errorTag(script)).toBe("CannotSignIn")
  const terminal = await client.call("auth/start", { provider: "openai", method: "terminal" })
  expect(errorTag(terminal)).toBe("CannotSignIn")
  expect(terminal.error?.data[0]?.error).toMatchObject({
    provider: "openai",
    message: expect.stringContaining("terminal"),
  })
  client.close()
})
