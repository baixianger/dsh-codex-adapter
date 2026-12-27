import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createToolResultMessage } from "@deepseek-ai/dsh-llm";
import {
  CodexCredentialStore,
  apply,
  OPENAI_CODEX_PROVIDER,
  createCodexAdapter,
  credentialPath
} from "../lib/index.js";

const credential = {
  type: "oauth",
  access: "access-token-value",
  refresh: "refresh-token-value",
  expires: 4_102_444_800_000,
  accountId: "account-id",
  email: "person@example.com"
};

function stubStore(value = credential) {
  return {
    read: async () => value,
    list: async () => [],
    modify: async (_id, fn) => fn(value),
    delete: async () => {}
  };
}

test("the profile carries every member the installed adapter reads", () => {
  const { profile } = createCodexAdapter({ store: stubStore(), env: {} });
  assert.equal(profile.provider, OPENAI_CODEX_PROVIDER);
  assert.equal(profile.displayName, "Codex");
  // The field dsh-codex 0.2.8/0.2.9 omits; without it prepareCall throws
  // "Cannot read properties of undefined (reading 'get')" on dsh-llm-pi-ai 0.1.5.
  assert.ok(profile.modelErrors instanceof Map, "modelErrors is the required per-model failure map");
  assert.ok(profile.configuredMaxTokens instanceof Map);
  assert.equal(typeof profile.streamIdleTimeoutMs, "number");
  assert.equal(typeof profile.retryPolicy, "object");
  assert.ok(profile.piProvider !== undefined);
});

test("the provider retry policy uses the resolved DSH shape instead of leaving retryableCodes undefined", () => {
  const { adapter } = createCodexAdapter({ store: stubStore(), env: {} });
  const policy = adapter.providerRetryPolicy(OPENAI_CODEX_PROVIDER);
  assert.equal(policy.mode, "normal");
  assert.equal(policy.maxRetries, 2);
  assert.equal(policy.initialDelayMs, 500);
  assert.equal(policy.maxDelayMs, 10_000);
  assert.equal(policy.jitterRatio, 0);
  assert.ok(Array.isArray(policy.retryableCodes));
  assert.ok(policy.retryableCodes.includes("RATE_LIMIT"));
  assert.ok(!policy.retryableCodes.includes("PI_AI_ERROR"), "provider-specific quota errors must not become generic retries");
});

test("the registered adapter lists models and resolves a call", async () => {
  const { adapter } = createCodexAdapter({ store: stubStore(), env: {} });
  const models = await adapter.listModels(OPENAI_CODEX_PROVIDER);
  assert.ok(models.length > 0, "the installed pi-ai catalog describes this route");
  const prepared = await adapter.prepareCall(OPENAI_CODEX_PROVIDER, models[0].id);
  assert.equal(typeof prepared.stream, "function");
});

test("apply registers exactly one adapter on the codex route", () => {
  const registered = [];
  const toolRegistrations = [];
  const searchProviders = [];
  const settingsRoutes = [];
  const ctx = {
    llm: { registerAdapter(routes, adapter) { registered.push({ routes, adapter }); } },
    logger: { debug() {} },
    on() {},
    get: () => undefined,
    effect: (registration) => registration(),
    inject(_deps, callback) {
      callback({
        // Framework methods live on every ctx; services come from the inject list.
        effect: (registration) => registration(),
        credentials: undefined,
        settings: { configure() { return () => {}; } },
        authorization: { registerFlow() {} },
        // The settings card's transport is a Fetch route under `/api`.
        connection: { fetch: { register: (route) => (settingsRoutes.push(route), () => undefined) } },
        webServer: {},
        // The imagegen registration path touches these three services.
        tools: { register: (definition) => (toolRegistrations.push(definition), () => undefined) },
        fs: {},
        attachments: {},
        // The search route registers itself on the web service.
        web: { registerSearchProvider: (provider) => (searchProviders.push(provider), () => undefined) }
      });
    }
  };
  apply(ctx, { credentialFile: "/tmp/dsh-codex-adapter-probe.json" });
  assert.equal(registered.length, 1);
  assert.deepEqual(registered[0].routes, [OPENAI_CODEX_PROVIDER]);
  assert.equal(typeof registered[0].adapter.listModels, "function");
  assert.deepEqual(toolRegistrations.map((definition) => definition.name), ["imagegen"]);
  assert.deepEqual(searchProviders.map((provider) => provider.id), ["openai-codex"]);
  assert.equal(searchProviders[0].available(), true);
  assert.deepEqual(settingsRoutes.map((route) => route.path), ["/api/dsh-codex-adapter"]);
});

test("credentialPath prefers an explicit absolute path, then DSH_HOME", () => {
  assert.equal(credentialPath("/tmp/explicit.json", { DSH_HOME: "/tmp/home" }), "/tmp/explicit.json");
  assert.equal(credentialPath(undefined, { DSH_HOME: "/tmp/home" }), "/tmp/home/.openai-codex-auth.json");
  assert.throws(() => credentialPath("relative.json", {}), /absolute path/);
});

test("the store round-trips the document envelope with owner-only permissions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dsh-codex-adapter-"));
  const filename = join(directory, ".openai-codex-auth.json");
  const store = new CodexCredentialStore(filename);

  assert.equal(await store.readCurrent(), undefined, "an absent document reads as no credential");
  const written = await store.modify(OPENAI_CODEX_PROVIDER, async () => credential);
  assert.equal(written.access, credential.access);

  const raw = JSON.parse(await readFile(filename, "utf8"));
  assert.equal(raw.version, 1);
  assert.equal(raw.credential.type, "oauth");
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  assert.deepEqual(await store.list(), [{ providerId: OPENAI_CODEX_PROVIDER, type: "oauth" }]);

  const refreshed = await store.modify(OPENAI_CODEX_PROVIDER, async (current) => ({ ...current, access: "rotated" }));
  assert.equal(refreshed.access, "rotated");
  assert.equal((await store.readCurrent()).access, "rotated");

  await store.delete();
  assert.equal(await store.readCurrent(), undefined);
});

test("a malformed document fails loudly instead of yielding a partial credential", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dsh-codex-adapter-bad-"));
  const filename = join(directory, ".openai-codex-auth.json");
  const store = new CodexCredentialStore(filename);

  await writeFile(filename, "{ not json", "utf8");
  await assert.rejects(() => store.readCurrent(), /not valid JSON/);

  await writeFile(filename, JSON.stringify({ version: 1, credential: { type: "api-key", key: "x" } }), "utf8");
  await assert.rejects(() => store.readCurrent(), /type must be oauth/);

  await writeFile(filename, JSON.stringify({ version: 2, credential }), "utf8");
  await assert.rejects(() => store.readCurrent(), /unsupported auth format version/);
});

test("the plugin mounts under a real Cordis context and serves status through its route", async (t) => {
  const { Context } = await import("@deepseek-ai/cordis");
  const plugin = await import("../lib/index.js");
  const registered = [];
  const routes = [];
  const ctx = new Context();
  ctx.provide("connection", { fetch: { register(route) { routes.push(route); return () => {}; } } });
  ctx.provide("llm", { registerAdapter(routes, adapter) { registered.push({ routes, adapter }); } });
  const directory = await mkdtemp(join(tmpdir(), "dsh-codex-adapter-cordis-"));
  const fiber = ctx.plugin(plugin.default ?? plugin, { credentialFile: join(directory, ".openai-codex-auth.json") });
  t.after(() => fiber.dispose());
  t.after(() => import("node:fs/promises").then(({ rm }) => rm(directory, { recursive: true, force: true })));
  await fiber.await();
  assert.equal(registered.length, 1, "the injected llm service received one adapter");
  assert.deepEqual(registered[0].routes, [OPENAI_CODEX_PROVIDER]);
  const models = await registered[0].adapter.listModels(OPENAI_CODEX_PROVIDER);
  assert.ok(models.length > 0, "the mounted adapter resolves the installed catalog");
  assert.equal(routes.length, 1);
  const response = await routes[0].fetch(new Request("http://localhost/api/dsh-codex-adapter", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: "status" }) }));
  const envelope = await response.json();
  assert.equal(envelope.ok, true, JSON.stringify(envelope));
  assert.equal(envelope.value.authenticated, false);
  assert.equal(envelope.value.features.writable, false);
});

test("Add account uses the pool even when the host owns the single-account OAuth key", async t => {
  const { Context } = await import("@deepseek-ai/cordis");
  const { createModels } = await import("@earendil-works/pi-ai");
  const plugin = await import("../lib/index.js");
  const ctx = new Context();
  const proto = Object.getPrototypeOf(createModels());
  const original = proto.setProvider;
  let record, route, name, sharedCalls = 0, registrations = 0;
  const grant = () => ({ type: "oauth", accountId: name, email: `${name}@example.invalid`, access: `test-${name}`, refresh: "fake", expires: Date.now() + 3600000 });
  // Only stub the remote exchange. pi-ai still chooses and writes its actual store.
  t.mock.method(proto, "setProvider", function (provider, ...args) {
    if (provider.id === OPENAI_CODEX_PROVIDER) provider = { ...provider, auth: { ...provider.auth, oauth: { ...provider.auth.oauth,
      login: async ({ prompt, signal }) => { await prompt({ type: "text", message: "Test browser callback", signal }); return grant(); }
    } } };
    return original.call(this, provider, ...args);
  });
  ctx.provide("connection", { fetch: { register(r) { route = r; return () => {}; } } });
  ctx.provide("llm", { registerAdapter() {} });
  ctx.provide("credentials", {
    async readRecord() { return record; },
    async modifyRecord(_, fn) { return record = await fn(record) ?? record; }
  });
  ctx.provide("authorization", {
    describe(key) { return key === "llm-pi-ai/openai-codex" ? { key } : undefined; },
    registerFlow() { registrations++; },
    async begin() { sharedCalls++; record = { kind: "grant", payload: grant() }; },
    cancel() { sharedCalls++; }
  });
  const directory = await mkdtemp(join(tmpdir(), "codex-oauth-"));
  const fiber = ctx.plugin(plugin.default ?? plugin, { credentialFile: join(directory, "auth.json") });
  t.after(() => fiber.dispose());
  await fiber.await();
  async function call(endpoint, args = {}) {
    const response = await route.fetch(new Request("http://localhost/api/dsh-codex-adapter", { method: "POST", body: JSON.stringify({ endpoint, args }) }));
    const result = await response.json();
    assert.equal(result.ok, true);
    return result.value;
  }
  async function settle() {
    for (let i = 0; i < 100; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
      const state = await call("login.state");
      if (state.prompt || state.phase !== "running") return;
    }
    assert.fail("login did not reach a prompt or finish");
  }
  for (name of ["A", "B", "C"]) {
    await call("login.begin", { method: "oauth" });
    await settle();
    assert.equal(sharedCalls, 0);
    assert.ok((await call("login.state")).prompt);
    if (name === "C") await call("login.cancel");
    else await call("login.answer", { value: "test" });
    await settle();
    assert.equal((await call("login.state")).phase, name === "C" ? "cancelled" : "authorized");
  }
  assert.equal(registrations, 0);
  assert.equal(sharedCalls, 0);
  assert.equal(record.payload.email, "A@example.invalid");
  assert.deepEqual(record.payload._codexAccounts.others.map(row => row.credential.email), ["B@example.invalid"]);
});

test("cancelled credential writes cannot commit and queued sign-out wins over refresh", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "dsh-codex-abort-"));
  t.after(() => import("node:fs/promises").then(({ rm }) => rm(directory, { recursive: true, force: true })));
  const store = new CodexCredentialStore(join(directory, "auth.json"));
  let release;
  const signal = new AbortController();
  const writing = store.modify(OPENAI_CODEX_PROVIDER, () => new Promise((resolve) => { release = () => resolve(credential); }), { signal: signal.signal });
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  signal.abort(new Error("cancelled")); release();
  await assert.rejects(writing, /cancelled/);
  assert.equal(await store.readCurrent(), undefined);
  const next = store.modify(OPENAI_CODEX_PROVIDER, async () => credential);
  const removing = store.delete();
  await next; await removing;
  assert.equal(await store.readCurrent(), undefined);
});

test('image-bearing tool history reaches the durable attachment service before transport', async () => {
  const ref = { attachmentId: 'generated-image', mediaType: 'image/png', width: 1312, height: 1199, bytes: 2714505 };
  const reached = new Error('attachment preparation reached');
  const calls = [];
  const { adapter } = createCodexAdapter({
    store: stubStore(), env: {},
    resolveAttachments: () => ({
      async readImageRequest(image, policy, signal) {
        calls.push({ image, policy, signal });
        throw reached;
      }
    })
  });
  await assert.rejects(async () => {
    for await (const _ of adapter.stream({
      provider: OPENAI_CODEX_PROVIDER, model: 'gpt-5.6-sol',
      messages: [createToolResultMessage({ callId: 'image-call', content: [{ type: 'image', attachment: ref }] })]
    })) { /* No network should be reached. */ }
  }, error => error === reached);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].image, ref);
  const { width, height, maxBytes, maxImageBytes, imageTargetBytes } = calls[0].policy;
  assert.equal(width, ref.width);
  assert.equal(height, ref.height);
  if (maxBytes !== undefined) assert.equal(maxBytes, 1048576);
  else {
    assert.equal(maxImageBytes, 786432);
    assert.equal(imageTargetBytes, 786432);
  }
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test("the loader updates live search and image settings on the registered instances", async () => {
  let enabled = false;
  let update, search, tool;
  const services = {
    settings: { configure: () => () => {} },
    web: { registerSearchProvider(provider) { search = provider; } },
    tools: { register(definition) { tool = definition; } },
    attachments: {}, fs: {}
  };
  const ctx = {
    llm: { registerAdapter() {} },
    effect: fn => fn(),
    get: name => services[name],
    on(event, handler) { if (event === "loader/volatile-update") update = handler; },
    inject(names, fn) { if (names.every(name => services[name])) fn({ ...services, effect: this.effect }); }
  };
  const ref = { get: () => ({ enabled }) };
  apply(ctx, { search: ref, imagegen: ref });
  assert.equal(search.available(), false);
  await assert.rejects(tool.execute({ prompt: "test" }, {}), /disabled/);
  enabled = true;
  update();
  assert.equal(search.available(), true);
  await assert.rejects(tool.execute({ prompt: "test", num_last_images_to_include: 1 }, {}), /outside an agent session/);
});
