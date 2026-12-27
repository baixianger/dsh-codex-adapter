import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CodexCredentialStore } from "../lib/index.js";
import {
  SETTINGS_NAMESPACE,
  createLoginController,
  createSurfaceHandler,
  handleSettingsRequest,
  installSettingsSection,
  registerAuthorizationFlow,
  registerSettingsChannel,
  translateNotice,
  translatePrompt
} from "../lib/surface.js";

const credential = { type: "oauth", access: "access-token-must-not-leak", refresh: "refresh-token-must-not-leak", expires: 9_999_999_999_999, email: "person@example.com" };

async function tempAuth() {
  const directory = await mkdtemp(join(tmpdir(), "dsh-codex-adapter-surface-"));
  const store = new CodexCredentialStore(join(directory, ".openai-codex-auth.json"));
  // The auth surface only needs read/modify/delete; seed through the real store.
  await store.modify("openai-codex", async () => credential);
  return store;
}

test("session watcher projects only safe metadata and serializes explicit single-session changes", async () => {
  const options = { auth: { status: async () => ({ authenticated: false }) }, controller: createLoginController({ begin: async () => {} }) };
  const request = { args: { sessionId: "s-1" } };
  assert.equal((await createSurfaceHandler(options)("watcher.bind", request)).error.code, "unavailable");
  const calls = [];
  const lock = Promise.withResolvers();
  const watcher = {
    snapshot: async () => ({ state: "waiting", available: true, sessionId: "s-1", resetAt: 12345, credential }),
    sessions: async (signal) => {
      assert.ok(signal instanceof AbortSignal);
      return [
        { id: "s-1", title: "Codex task", model: "gpt-5", running: true, credential, cwd: "/private/path" },
        { id: "s-2", title: null, model: "gpt-5", running: false, unexpected: credential.access },
        { id: "", title: "bad", model: "gpt-5" },
        { id: "s-3", title: "bad model", model: "" }
      ];
    },
    bind: async id => { calls.push(id); await lock.promise; },
    unbind: async id => { calls.push(id); }
  };
  const handler = createSurfaceHandler({ ...options, watcher });
  assert.deepEqual((await handler("status", {})).value.watcher, { state: "waiting", available: true, sessionId: "s-1", resetAt: 12345 });
  assert.deepEqual((await handler("watcher.sessions", {})).value, { items: [
    { id: "s-1", title: "Codex task", model: "gpt-5", running: true },
    { id: "s-2", title: null, model: "gpt-5", running: false }
  ] });
  watcher.sessions = async () => { throw new Error(credential.access); };
  const listError = await handler("watcher.sessions", {});
  assert.equal(listError.error.code, "unavailable");
  assert.doesNotMatch(JSON.stringify(listError), /must-not-leak/);
  for (const id of [null, "", "  ", 1, "s-1\ns-2", "a".repeat(513)]) {
    assert.equal((await handler("watcher.bind", { args: { sessionId: id } })).error.code, "bad-request");
  }
  const pending = handler("watcher.bind", request);
  assert.equal((await handler("watcher.unbind", request)).error.code, "busy");
  assert.equal((await handler("login.begin", {})).error.code, "busy");
  lock.resolve();
  assert.equal((await pending).ok, true);
  assert.equal((await handler("watcher.unbind", request)).ok, true);
  assert.deepEqual(calls, ["s-1", "s-1"]);
  watcher.snapshot = async () => { throw new Error(credential.access); };
  assert.deepEqual((await handler("status", {})).value.watcher, { state: "off", available: false });
  for (const code of ["not-codex", "not-idle", "not-found", "already-bound", "unavailable", "secret-error"]) {
    watcher.bind = async () => { throw Object.assign(new Error(credential.access), { code }); };
    const result = await handler("watcher.bind", request);
    assert.equal(result.error.code, code === "secret-error" ? "unavailable" : code);
    assert.doesNotMatch(JSON.stringify(result), /secret-error|must-not-leak/);
  }
});

test("account surface exposes only roster metadata and serializes changes with login", async () => {
  const calls = [];
  const controller = createLoginController({ begin: async () => {} });
  const row = { id: "a", label: "A", active: true, primary: true, resetAt: 123, unavailable: true };
  const auth = { status: async () => ({ authenticated: true }), logout: async () => calls.push("logout") };
  const pool = {
    snapshot: async () => ({ mode: "priority", accounts: [{ ...row, credential }], credential }),
    prefer: async id => { calls.push(`prefer:${id}`); return false; }, remove: async id => calls.push(`remove:${id}`),
    setMode: async mode => calls.push(mode)
  };
  const handle = createSurfaceHandler({ auth, controller, pool });
  assert.deepEqual((await handle("status")).value.pool, { mode: "priority", accounts: [row] });
  assert.equal((await handle("account.mode", { args: { mode: "invalid" } })).error.code, "bad-request");
  assert.equal((await handle("account.remove", { args: { id: " " } })).error.code, "bad-request");
  controller.begin("oauth");
  assert.equal((await handle("account.prefer", { args: { id: "a" } })).error.code, "busy");
  controller.cancel();
  const preferring = handle("account.prefer", { args: { id: "a" } });
  assert.equal((await handle("login.begin")).error.code, "busy");
  assert.deepEqual((await preferring).value, { updated: true, active: false });
  assert.ok((await handle("account.remove", { args: { id: "b" } })).ok);
  for (const mode of ["manual", "sticky", "priority"]) assert.ok((await handle("account.mode", { args: { mode } })).ok);
  assert.equal((await handle("logout")).value.authenticated, true);
  assert.deepEqual(calls, ["prefer:a", "remove:b", "manual", "sticky", "priority", "logout"]);
  assert.equal((await createSurfaceHandler({ auth, controller })("account.mode")).error.code, "unavailable");
});

test("the login controller parks a prompt until the surface answers it", async () => {
  const seen = [];
  const controller = createLoginController({
    begin: async ({ method, signal, interaction }) => {
      seen.push(method);
      interaction.notify({ type: "auth_url", url: "https://example.test/a" });
      const code = await interaction.prompt({ type: "manual_code", message: "Paste the code" });
      seen.push(code);
      assert.equal(signal.aborted, false);
    }
  });

  assert.equal(controller.state().phase, "idle");
  const started = controller.begin("oauth");
  assert.equal(started.phase, "running");
  await Promise.resolve();
  const waiting = controller.state();
  assert.equal(waiting.prompt.message, "Paste the code");
  assert.deepEqual(waiting.notices, [{ message: "Open this page to continue signing in", url: "https://example.test/a" }]);

  controller.answer("1234");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(controller.state().phase, "authorized");
  assert.deepEqual(seen, ["oauth", "1234"]);
});

test("a select prompt reaches the wire as its own kind, and the option id is the answer", async () => {
  let chosen;
  const controller = createLoginController({
    begin: async ({ interaction }) => {
      chosen = await interaction.prompt({
        type: "select",
        message: "Select OpenAI Codex login method:",
        options: [
          { id: "browser", label: "Browser login (default)" },
          { id: "device_code", label: "Device code login (headless)" }
        ]
      });
    }
  });

  controller.begin("oauth");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const waiting = controller.state();
  assert.equal(waiting.prompt.kind, "select", "pi-ai's method question keeps its kind");
  assert.equal(waiting.prompt.message, "Select OpenAI Codex login method:");
  assert.deepEqual(waiting.prompt.options, [
    { id: "browser", label: "Browser login (default)" },
    { id: "device_code", label: "Device code login (headless)" }
  ]);

  controller.answer("browser");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(chosen, "browser");
  assert.equal(controller.state().phase, "authorized");
});

test("the interaction hands the flow a signal that aborts with the attempt", async () => {
  let observed;
  const controller = createLoginController({
    begin: async ({ interaction }) => {
      // pi-ai wires its browser-flow abort handling onto this signal, so a
      // missing one fails the flow the moment it starts.
      observed = interaction.signal;
      await interaction.prompt({ type: "manual_code", message: "Paste the code" });
    }
  });

  controller.begin("oauth");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(observed, "the interaction carries a signal");
  assert.equal(observed.aborted, false);
  controller.cancel();
  assert.equal(observed.aborted, true, "withdrawing the attempt aborts the flow");
});

test("a prompt the provider itself withdraws stops being reported", async () => {
  const controller = createLoginController({
    begin: async ({ interaction }) => {
      const raced = new AbortController();
      const pending = interaction.prompt({ type: "manual_code", message: "Paste the code", signal: raced.signal });
      await Promise.resolve();
      raced.abort(new Error("the browser callback won"));
      await pending.catch(() => undefined);
    }
  });

  controller.begin("oauth");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const settled = controller.state();
  assert.equal(settled.prompt, null, "the withdrawn question is no longer shown");
  assert.equal(settled.phase, "authorized");
});

test("a second sign-in is refused while one runs, and cancel settles it", async () => {
  const controller = createLoginController({
    begin: ({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("withdrawn")), { once: true });
    })
  });
  controller.begin("oauth");
  await Promise.resolve();
  assert.throws(() => controller.begin("oauth"), /already running/);
  controller.cancel();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(controller.state().phase, "cancelled");
});

test("a failed sign-in reports its message instead of staying pending", async () => {
  const controller = createLoginController({ begin: async () => { throw new Error("invalid_grant"); } });
  controller.begin("oauth");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const state = controller.state();
  assert.equal(state.phase, "failed");
  assert.equal(state.error, "invalid_grant");
});

test("the status snapshot carries the in-flight sign-in, its notices, and its question", async () => {
  // The card polls ONE endpoint. A card that mounts again — or a browser page
  // that reloads — while a sign-in runs must see the pending state from the
  // host, otherwise the poll interval dies with the component that owned it and
  // the card never converges.
  let release;
  const parked = new Promise((resolve) => { release = resolve; });
  const controller = createLoginController({
    begin: async ({ interaction }) => {
      interaction.notify({ type: "auth_url", url: "https://auth.example/authorize" });
      await interaction.prompt({ type: "select", message: "Select OpenAI Codex login method:", options: [{ id: "browser", label: "Browser" }] });
      await parked;
    }
  });
  const auth = {
    status: async () => ({ authenticated: false, document: "/tmp/auth.json" }),
    importFrom: async () => credential,
    logout: async () => undefined
  };
  const handler = createSurfaceHandler({ auth, controller });

  const idle = await handler("status", { args: {} });
  assert.equal(idle.value.signingIn, false, "an idle host reports no sign-in");
  assert.equal(idle.value.prompt, null);

  controller.begin("oauth");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const running = await handler("status", { args: {} });
  assert.equal(running.value.signingIn, true, "the host owns the pending state");
  assert.equal(running.value.phase, "running");
  assert.deepEqual(running.value.notices, [{ message: "Open this page to continue signing in", url: "https://auth.example/authorize" }]);
  assert.equal(running.value.prompt.kind, "select", "the parked question rides the same snapshot");
  assert.deepEqual(running.value.prompt.options, [{ id: "browser", label: "Browser" }]);

  controller.answer("browser");
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const settled = await handler("status", { args: {} });
  assert.equal(settled.value.signingIn, false);
  assert.equal(settled.value.phase, "authorized");
  assert.equal(settled.value.prompt, null);
});

test("the channel answers every endpoint with an RpcResult and no credential material", async () => {
  const store = await tempAuth();
  const auth = {
    status: async () => ({ authenticated: true, document: store.filename, account: "person@example.com", expiresAt: credential.expires, expired: false }),
    importFrom: async () => credential,
    logout: async () => { await store.delete(); },
    login: async () => credential
  };
  const controller = createLoginController({ begin: async () => undefined });
  const handler = createSurfaceHandler({ auth, controller });

  const status = await handler("status", { args: {} });
  assert.equal(status.ok, true);
  assert.equal(status.value.account, "person@example.com");
  assert.equal(status.value.expiresAt, credential.expires, "credential expiry is separate from the login deadline");

  const imported = await handler("import", { args: {} });
  assert.deepEqual(imported, { ok: true, value: { imported: true, account: "person@example.com" } });
  assert.equal(JSON.stringify(imported).includes(credential.access), false, "the token never crosses the channel");

  assert.deepEqual(await handler("logout", { args: {} }), { ok: true, value: { authenticated: false } });
  assert.equal((await handler("login.begin", { args: {} })).value.phase, "running");
  assert.equal((await handler("login.cancel", { args: {} })).value.phase, "cancelled");

  const unknown = await handler("nope", { args: {} });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, "bad-request");
  const badArgs = await handler("status", { args: "nope" });
  assert.equal(badArgs.error.code, "bad-request");
  const thrown = await handler("status", { args: {} });
  assert.equal(thrown.ok, true);
});

test("a throwing endpoint becomes an error envelope rather than a transport failure", async () => {
  const handler = createSurfaceHandler({
    auth: {
      status: async () => { throw new Error('room "x" does not exist'); },
      importFrom: async () => credential,
      logout: async () => {},
      login: async () => credential
    },
    controller: createLoginController({ begin: async () => undefined })
  });
  assert.deepEqual(await handler("status", { args: {} }), {
    ok: false,
    error: { code: "internal", message: 'room "x" does not exist', details: {} }
  });
});

test("the host surfaces are published through their seams", async () => {
  const calls = { sections: [], flows: [], routes: [], injected: [] };
  const services = {
    settings: { configure(policy, owner) { calls.sections.push({ owner, policy }); return () => {}; } },
    authorization: { registerFlow(flow) { calls.flows.push(flow); } },
    connection: {
      fetch: { register(route) { calls.routes.push(route); return () => {}; } }
    }
  };
  const ctx = {
    fiber: {},
    on(event, handler) { calls[event] = handler; },
    get: () => undefined,
    inject(deps, callback) {
      calls.injected.push([...deps]);
      // Model the real contract: a callback reads only the services it
      // declared, while the framework methods every ctx carries (effect, on)
      // stay available. Handing it every service is how an undeclared
      // `ctx.connection` access slipped past this test while the live route
      // never registered.
      callback({
        effect: (registration) => registration(),
        ...Object.fromEntries(deps.map((name) => [name, services[name]]))
      });
    }
  };

  installSettingsSection(ctx, { onResolved: () => { calls.resolved = true; } });
  registerAuthorizationFlow(ctx, { provider: "openai-codex", label: "OpenAI Codex", methods: [{ id: "oauth", label: "Sign in" }], run: async () => {} });
  registerSettingsChannel(ctx, async (endpoint) => ({ ok: true, value: { endpoint } }));

  assert.deepEqual(calls.injected, [["settings"], ["authorization"], ["connection"]], "every seam is declared, never read as an ambient property");

  assert.equal(calls.sections.length, 1);
  assert.deepEqual(calls.sections[0], { owner: ctx.fiber, policy: { auto: false } });
  calls["loader/volatile-update"]();
  assert.equal(calls.resolved, true);

  assert.equal(calls.flows.length, 1);
  assert.equal(calls.flows[0].label, "OpenAI Codex");
  assert.match(String(calls.flows[0].key), /openai-codex/);

  // The card's transport is a Fetch route under `/api` — the single path this
  // deployment mounts and fences — not a per-plugin RPC channel.
  assert.deepEqual(calls.routes.map((route) => [route.path, route.methods, route.requestBody]), [
    ["/api/dsh-codex-adapter", ["POST"], "buffered"]
  ]);
  const response = await calls.routes[0].fetch({ json: async () => ({ endpoint: "status", args: {} }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.deepEqual(await response.json(), { ok: true, value: { endpoint: "status" } });
});

test("the settings route answers an RpcResult for every input", async () => {
  const seen = [];
  const handler = async (endpoint, payload) => {
    seen.push({ endpoint, args: payload?.args });
    return { ok: true, value: { endpoint } };
  };

  const ok = await handleSettingsRequest(handler, { json: async () => ({ endpoint: "status", args: { a: 1 } }) });
  assert.deepEqual(await ok.json(), { ok: true, value: { endpoint: "status" } });
  assert.deepEqual(seen, [{ endpoint: "status", args: { a: 1 } }]);

  // A body that is not JSON and one without an endpoint are answered as
  // envelopes: a throw here would surface in the browser as an opaque
  // transport failure instead of a message a human can act on.
  const notJson = await handleSettingsRequest(handler, { json: async () => { throw new Error("bad json"); } });
  assert.equal(notJson.status, 200);
  assert.equal((await notJson.json()).ok, false);

  const noEndpoint = await handleSettingsRequest(handler, { json: async () => ({ args: {} }) });
  assert.equal(noEndpoint.status, 200);
  const envelope = await noEndpoint.json();
  assert.equal(envelope.ok, false);
  assert.match(envelope.error.message, /endpoint/);
});

test("provider notices and prompts become seam shapes", () => {
  assert.deepEqual(translateNotice({ type: "auth_url", url: "https://example.test", instructions: "Open it" }), { message: "Open it", url: "https://example.test" });
  assert.deepEqual(translateNotice({ type: "device_code", userCode: "ABCD", verificationUri: "https://example.test/device" }), {
    message: "Enter the code ABCD at https://example.test/device",
    url: "https://example.test/device",
    code: "ABCD"
  });
  assert.deepEqual(translateNotice({ type: "progress", message: "waiting" }), { message: "waiting" });
  assert.deepEqual(translatePrompt({ type: "manual_code", message: "Paste", placeholder: "code" }), { kind: "text", message: "Paste", placeholder: "code" });
  assert.deepEqual(translatePrompt({ type: "secret", message: "Key" }), { kind: "secret", message: "Key" });
  assert.deepEqual(translatePrompt({ type: "select", message: "Pick", options: [{ id: "oauth", label: "OAuth" }] }), {
    kind: "select",
    message: "Pick",
    options: [{ id: "oauth", label: "OAuth" }]
  });
});

test("a timed-out sign-in aborts, clears its prompt and ignores late provider completion", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let release, signal;
  const controller = createLoginController({ timeoutMs: 100, begin: async (input) => {
    signal = input.signal;
    await new Promise((resolve) => { release = resolve; });
  } });
  controller.begin("oauth");
  await Promise.resolve();
  t.mock.timers.tick(101);
  assert.equal(signal.aborted, true);
  assert.equal(controller.state().phase, "failed");
  assert.match(controller.state().error, /timed out/);
  release();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(controller.state().phase, "failed");
  assert.equal(controller.state().prompt, null);
  controller.begin("oauth");
  controller.cancel();
  assert.equal(controller.state().phase, "cancelled");
});

test("import locks out overlapping account mutations and reports its operation", async () => {
  let release;
  const controller = createLoginController({ begin: async () => {} });
  const handler = createSurfaceHandler({ controller, auth: {
    status: async () => ({ authenticated: false }),
    importFrom: () => new Promise((resolve) => { release = () => resolve(credential); }),
    logout: async () => { throw new Error("must not execute concurrently"); }
  } });
  const importing = handler("import", {});
  assert.equal((await handler("status", {})).value.operation, "import");
  for (const endpoint of ["import", "logout", "login.begin"]) assert.equal((await handler(endpoint, {})).error.code, "busy");
  release(); await importing;
  assert.equal((await handler("status", {})).value.operation, null);
});

test("an authorization seam select prompt retains its kind and withdrawal signal", async () => {
  const withdrawn = new AbortController();
  const controller = createLoginController({ begin: ({ interaction }) => interaction.prompt({ kind: "select", message: "Choose", options: [{ id: "browser", label: "Browser" }], signal: withdrawn.signal }) });
  controller.begin("oauth"); await Promise.resolve();
  assert.equal(controller.state().prompt.kind, "select");
  withdrawn.abort(); await Promise.resolve(); await Promise.resolve();
  assert.equal(controller.state().prompt, null);
  controller.cancel();
});

test("feature controls persist narrow patches with revision checks and reject unknown keys", async () => {
  const { createFeatureSettings } = await import("../lib/surface.js");
  const writes = [];
  const features = createFeatureSettings(() => ({ writable: true, describe: () => [{ ns: "llm-openai-codex-adapter", revision: 3, value: { imagegen: { enabled: true, model: "gpt-image-2" }, search: { enabled: true, mode: "cached" }, credentialFile: "private-path" } }], update: async (...args) => writes.push(args) }), () => ({}));
  assert.doesNotMatch(JSON.stringify(features.read()), /private-path/);
  await features.update({ field: "search.mode", value: "live", revision: 3 });
  assert.deepEqual(writes, [["llm-openai-codex-adapter", { search: { mode: "live" } }, 3]]);
  await assert.rejects(() => features.update({ field: "credentialFile", value: "/tmp/x", revision: 3 }), /Unsupported/);
  await assert.rejects(() => features.update({ field: "imagegen.enabled", value: true }), /revision/);
});

test("fast mode defaults off, persists independently, and requires boolean values and the current revision", async () => {
  const { createFeatureSettings } = await import("../lib/surface.js");
  const entry = { ns: "custom", revision: 1, value: { search: { enabled: false }, reasoningEffort: "high" } };
  const settings = { writable: true, describe: () => [entry], async update(ns, patch, revision) {
    assert.equal(ns, entry.ns);
    assert.deepEqual(Object.keys(patch), ["fastMode"]);
    if (revision !== entry.revision) throw Error("conflict");
    Object.assign(entry.value, patch);
    entry.revision++;
  } };
  const open = () => createFeatureSettings(() => settings, () => ({}), entry.ns);
  const update = (value, revision = entry.revision) => open().update({ field: "fastMode", value, revision });
  assert.equal(open().read().fastMode, false);
  for (const bad of ["true", 1, null, { enabled: true }]) await assert.rejects(update(bad), /Unsupported/);
  await assert.rejects(update(true, -1), /revision/);
  assert.equal((await update(true)).fastMode, true);
  assert.equal(open().read().fastMode, true);
  await assert.rejects(update(false, 1), /conflict/);
  assert.equal((await update(false)).fastMode, false);
  assert.deepEqual(entry.value, { fastMode: false, search: { enabled: false }, reasoningEffort: "high" });
  settings.writable = false;
  await assert.rejects(update(true), /read-only/);
  const fallback = createFeatureSettings(() => undefined, () => ({ fastMode: true })).read();
  assert.equal(fallback.fastMode, true);
  assert.equal(fallback.writable, false);
});
