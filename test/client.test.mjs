import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the settings surfaces register into the settings navigation and the Plugins page", async () => {
  let plugin;
  const headChildren = [];
  globalThis.document = {
    querySelector: () => null,
    createElement: () => ({ setAttribute() {}, textContent: "", toString: () => "" }),
    head: { appendChild(node) { headChildren.push(node); } }
  };
  globalThis.window = {
    __ModuleLoader__: {
      load(entry) {
        plugin = entry.factory((id) => {
          assert.equal(id, "react");
          return { createElement(type,props) {return {type,props};}, useState() {}, useCallback() {}, useEffect() {} };
        });
      }
    }
  };
  try {
    await import(`../lib/client.js?test=${Date.now()}`);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }

  assert.equal(plugin.inject.includes("slots"), true);
  assert.equal(plugin.inject.includes("locale"), true);
  assert.equal(plugin.inject.includes("connection"), false, "the card posts to the host route; it needs no Connection service");

  const registrations = [];
  const disposed = [];
  const effects = [];
  let messages;
  plugin.apply({
    locale: { bind: () => (key) => messages.en[key], register: (_,dict) => {messages=dict;return ()=>{};} },
    effect(callback) {
      const dispose = callback();
      effects.push(dispose);
      return dispose;
    },
    slots: {
      inject(name, mount) { mount(); return () => disposed.push(name); },
      register(options, component) { registrations.push({ options, component }); }
    }
  });

  const section = registrations.find(({ options }) => options.name === "settings.section");
  const card = registrations.find(({ options }) => options.name === "settings.plugin.item");
  const toolview = registrations.find(({ options }) => options.name === "tool.call.toolview");
  assert.ok(section, "the settings navigation gets its own page");
  assert.equal(section.options.id, "openai-codex");
  assert.equal(section.options.order, 37);
  assert.equal(section.options.label(),'Codex Adapter');
  assert.equal(messages.zh.fastModeTitle, "快速模式");
  assert.match(messages.zh.fastModeHint, /支持的模型.*不改变推理强度.*可能消耗更多额度/);
  assert.equal(messages.en.fastModeTitle, "Fast mode");
  assert.match(messages.en.fastModeHint, /supported models.*without changing reasoning effort.*more quota/);
  const icon=registrations.find(row=>row.options.name==='settings.section.icon');
  assert.equal(icon.options.id,section.options.id);
  const glyph=icon.component({size:18,active:true});
  assert.equal(glyph.props.width,18);assert.equal(glyph.props.stroke,'currentColor');
  assert.equal(card, undefined, "the Plugins page projects settings.section directly");
  assert.ok(toolview, "the conversation view claims the imagegen key");
  assert.equal(toolview.options.key, "imagegen", "the key is the wire tool name the owner dispatches");
  assert.equal(toolview.options.children, undefined, "the shipped gallery slot is owned by read_image; a second declaration throws at load");
  assert.equal(typeof toolview.component, "function");
  assert.equal(effects.length, 5, "styles, dictionaries, store, visibility and surfaces are Fiber-owned");
  for (const dispose of effects.reverse()) dispose?.();
  assert.deepEqual(disposed, ["settings.section.icon", "settings.section", "tool.call.toolview"]);
});

/** A React double that keeps hook state across explicit render passes. */
function fakeReact() {
  const states = [];
  let cursor = 0;
  let pending = [];
  const cleanups = [];
  const api = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], (next) => { states[index] = typeof next === "function" ? next(states[index]) : next; }];
    },
    useCallback(callback) {
      return callback;
    },
    useEffect(callback) {
      pending.push(callback);
    },
    render(component, props) {
      cursor = 0;
      pending = [];
      const tree = component(props);
      return {
        tree,
        flush() {
          const effects = pending;
          pending = [];
          for (const effect of effects) {
            const cleanup = effect();
            if (typeof cleanup === "function") cleanups.push(cleanup);
          }
        },
        unmount() {
          for (const cleanup of cleanups.splice(0)) cleanup();
        }
      };
    }
  };
  return api;
}

/** Walk a rendered tree for the first element whose children include the label. */
function findByLabel(node, label) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByLabel(child, label);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (node === null || typeof node !== "object") return undefined;
  if (node.type === "button" && findByLabel(node.children, label)) return node;
  if (Array.isArray(node.children) && node.children.some((child) => child === label)) return node;
  return findByLabel(node.children ?? [], label);
}

/** Walk a rendered tree for the first element of the given type. */
function findByType(node, type) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByType(child, type);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (node === null || typeof node !== "object") return undefined;
  if (node.type === type) return node;
  return findByType(node.children ?? [], type);
}

/** Let queued promises settle. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Load the client bundle with a caller-supplied React double. */
let renderImportId = 0;
async function loadClient(React) {
  let plugin;
  globalThis.document = {
    querySelector: () => null,
    createElement: () => ({ setAttribute() {}, textContent: "", toString: () => "" }),
    head: { appendChild() {} }
  };
  globalThis.window = {
    __ModuleLoader__: {
      load(entry) {
        plugin = entry.factory((id) => {
          assert.equal(id, "react");
          return React;
        });
      }
    }
  };
  try {
    // Each test installs a new loader. A cached import skips its registration.
    await import(`../lib/client.js?render=${++renderImportId}`);
    assert.ok(plugin, "the client must register with this test's loader");
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
  return plugin;
}

test("each client loader runs even when imports share a clock tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10000 });
  const first = await loadClient(fakeReact());
  const second = await loadClient(fakeReact());
  assert.notEqual(first, second);
});

test("the imagegen card renders the image the tool returned", async () => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const registrations = [];
  plugin.apply({
    connection: { rpc: { async call() { return { ok: true, value: { authenticated: false } }; } } },
    locale: { bind: () => (key) => key, register: () => () => {} },
    effect: (callback) => callback(),
    slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => registrations.push({ options, component }) }
  });
  const view = registrations.find(({ options }) => options.name === "tool.call.toolview");
  const ref = { attachmentId: "sha256:abcdef", mediaType: "image/png", bytes: 841097, width: 1254, height: 1254, name: "generated.png" };
  const block = {
    kind: "tool-result",
    call: { name: "imagegen", argsRaw: JSON.stringify({ prompt: "a minimal blue circle" }) },
    content: [{ type: "text", text: "<image>image/png, 1254x1254 px</image>" }, { type: "image", attachment: ref }],
    isError: false
  };
  const loaded = [];
  const loadImage = async (attachment) => { loaded.push(attachment.attachmentId); return "blob:generated-1"; };

  const first = React.render(view.component, { block, loadImage });
  assert.match(JSON.stringify(first.tree), /genRunning|GenTitle/, "the settled card still shows its head");
  first.flush();
  await Promise.resolve();
  await Promise.resolve();

  const second = React.render(view.component, { block, loadImage });
  const rendered = JSON.stringify(second.tree);
  assert.deepEqual(loaded, ["sha256:abcdef"], "the card loads exactly the returned attachment");
  assert.match(rendered, /blob:generated-1/, "the loaded URL reaches an image element");
  assert.match(rendered, /"img"/, "the card renders an image, not just metadata");
  assert.match(rendered, /a minimal blue circle/, "the prompt is shown");
  assert.match(rendered, /1254x1254/, "the tool's own text block is preserved");
});

test("the imagegen card covers the running and failed states", async () => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const registrations = [];
  plugin.apply({
    connection: { rpc: { async call() { return { ok: true, value: { authenticated: false } }; } } },
    locale: { bind: () => (key) => key, register: () => () => {} },
    effect: (callback) => callback(),
    slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => registrations.push({ options, component }) }
  });
  const view = registrations.find(({ options }) => options.name === "tool.call.toolview");

  const running = React.render(view.component, { block: { callId: "c1", name: "imagegen", argsRaw: '{"prompt":"x"}', subCalls: [] } });
  assert.match(JSON.stringify(running.tree), /genRunning/, "a call without a result reads as generating");
  assert.match(JSON.stringify(running.tree), /"role":"progressbar"/, "a running generation shows an indeterminate progress bar");

  const failed = React.render(view.component, {
    block: { kind: "tool-result", call: { name: "imagegen", argsRaw: "{}" }, content: [{ type: "text", text: "OpenAI Codex image request failed (HTTP 400)" }], isError: true }
  });
  const rendered = JSON.stringify(failed.tree);
  assert.match(rendered, /HTTP 400/, "the provider's own failure text is shown");
  assert.doesNotMatch(rendered, /"img"/, "no image element is invented for a failure");
  const row=block=>JSON.stringify(React.render(view.component,{block}).tree);
  assert.match(row({phase:'preparing'}),/genPreparing/);
  assert.match(row({phase:'start',argsRaw:'{"referenced_image_paths":["a.png"]}'}),/genEditing/);
  const receipt={callTime:1000,time:13500,content:[],isError:false};
  assert.match(row(receipt),/genMissing/);
  const aborted=row({...receipt,isError:true,error:{code:'ABORTED'}});
  assert.match(aborted,/genStopped/);assert.match(aborted,/12.5 s/);assert.doesNotMatch(aborted,/genDone|progressbar/);
  const saved=row({...receipt,content:[{type:'image',attachment:{attachmentId:'id',width:200,height:100}},
    {type:'text',text:'<image>PNG</image>\n<output_path operation="update">out.png</output_path>'}]});
  assert.match(saved,/genUpdated: out.png/);assert.doesNotMatch(saved,/genUnsaved/);
  assert.doesNotMatch(row({...receipt,callTime:null}),/12.5 s/);
});

test("the sign-in card answers a select prompt with an option id", async () => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const registrations = [];
  const answers = [];
  const seen = [];
  const selectPrompt = {
    kind: "select",
    message: "Select OpenAI Codex login method:",
    options: [
      { id: "browser", label: "Browser login (default)" },
      { id: "device_code", label: "Device code login (headless)" }
    ]
  };
  // The host owns the pending state and reports it from `status`, so the stub
  // models exactly that: one endpoint whose snapshot carries the parked prompt.
  let signingIn = false;
  let prompt = null;
  // The card posts to the host's `/api` Fetch route; the test stands in for the
  // browser's fetch and for Connection's fence.
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (path, init) => {
    assert.equal(path, "/api/dsh-codex-adapter");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["content-type"], "application/json");
    const body = JSON.parse(init.body);
    seen.push(body.endpoint);
    let value;
    if (body.endpoint === "status") {
      value = { authenticated: false, document: "/tmp/auth.json", signingIn, phase: signingIn ? "running" : "idle", notices: [], prompt };
    } else if (body.endpoint === "login.begin") {
      signingIn = true;
      prompt = selectPrompt;
      value = { phase: "running" };
    } else if (body.endpoint === "login.answer") {
      answers.push(body.args.value);
      prompt = null;
      value = { phase: "running" };
    } else {
      value = {};
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, value }) };
  };
  try {
    plugin.apply({
      locale: { bind: () => (key) => key, register: () => () => {} },
      effect: (callback) => callback(),
      slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => registrations.push({ options, component }) }
    });
    const card = registrations.find(({ options }) => options.name === "settings.section").component;

    let pass = React.render(card, {});
    pass.flush();
    await settle();

    pass = React.render(card, {});
    assert.ok(findByLabel(pass.tree, "signedOut"), "a mounted card shows the snapshot it polled");
    const signIn = findByLabel(pass.tree, "signIn");
    assert.ok(signIn, "the sign-in button is rendered");
    signIn.props.onClick();
    await settle();
    await settle();

    pass = React.render(card, {});
    const browser = findByLabel(pass.tree, "browser");
    const device = findByLabel(pass.tree, "device");
    assert.ok(browser, "a select prompt becomes one button per option, not a text box");
    assert.ok(device, "every option is offered");
    assert.equal(findByType(pass.tree, "input"), undefined, "a select prompt renders no text input");

    browser.props.onClick();
    await settle();
    await settle();
    assert.deepEqual(answers, ["browser"], "the card answers with the option id, which is what pi-ai selects on");
    assert.ok(seen.includes("status"), "the card polls the snapshot endpoint");
    assert.ok(!seen.includes("login.state"), "the prompt arrives with the snapshot, not from a second endpoint");
    pass.unmount();
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test("the card polls while a sign-in runs and stops converging only when it settles", async () => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const registrations = [];
  let polls = 0;
  let signingIn = true;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (_path, init) => {
    const body = JSON.parse(init.body);
    if (body.endpoint === "status") {
      polls += 1;
      // The first poll reports the in-flight sign-in; the second reports it done.
      if (polls >= 2) signingIn = false;
      return { ok: true, status: 200, json: async () => ({ ok: true, value: {
        authenticated: !signingIn,
        signingIn,
        phase: signingIn ? "running" : "authorized",
        notices: [],
        prompt: null,
        document: "/tmp/auth.json"
      } }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, value: {} }) };
  };
  try {
    plugin.apply({
      locale: { bind: () => (key) => key, register: () => () => {} },
      effect: (callback) => callback(),
      slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => registrations.push({ options, component }) }
    });
    const card = registrations.find(({ options }) => options.name === "settings.section").component;

    // Mount: the very first snapshot already says "signing in", which is the
    // whole point — a card that mounts mid-flow converges without any local
    // knowledge of the attempt.
    const first = React.render(card, {});
    first.flush();
    await settle();
    const mounted = React.render(card, {});
    assert.ok(findByLabel(mounted.tree, "signingIn"), "a remounted card sees the host's pending state");
    assert.match(JSON.stringify(mounted.tree), /"role":"progressbar"/, "a running sign-in shows an indeterminate progress bar");
    assert.ok(findByType(mounted.tree, "span"), "the state row renders");
    assert.ok(!findByLabel(mounted.tree, "signIn"), "the primary action is Cancel while signing in");
    mounted.unmount();

    // Two polls of the snapshot: the second carries the settled credential.
    const second = React.render(card, {});
    second.flush();
    await settle();
    const settled = React.render(card, {});
    assert.ok(findByLabel(settled.tree, "signedIn"), "the card converges onto the settled snapshot");
    assert.ok(polls >= 2, `the card polled the snapshot endpoint (${polls})`);
    settled.unmount();
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test("the card styles use only aliases this deployment's theme defines", async () => {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  for (const token of [
    "--dsw-alias-bg-layer-1",
    "--dsw-alias-bg-layer-2",
    "--dsw-alias-border-l1",
    "--dsw-alias-border-l2",
    "--dsw-alias-label-primary",
    "--dsw-alias-label-secondary",
    "--dsw-alias-brand-primary",
    "--dsw-alias-state-error-primary",
    "--dsw-alias-state-success-primary",
    "--dsw-alias-state-warn-primary",
    "--dsw-alias-bg-base"
  ]) {
    assert.match(source, new RegExp(`var\\(${token}`), `${token} is a live theme alias`);
  }
  // The theme inspector exposes a subset, not the complete token registry.
  assert.doesNotMatch(source, /--dsw-alias-text-secondary/);
  assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, "no literal colors");
});

test("product copy is localized rather than hardcoded English", async () => {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  assert.match(source, /zh: \{/);
  assert.match(source, /en: \{/);
  assert.match(source, /ctx\.locale\.register\(NS, dictionaries\)/);
  assert.match(source, /ctx\.locale\.bind\(NS\)/);
});

test("the sign-in flow drives the host route's endpoints", async () => {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  for (const endpoint of ["status", "login.begin", "login.answer", "login.cancel", "import", "logout"]) {
    assert.match(source, new RegExp(`"${endpoint.replace(".", "\\.")}"`), `${endpoint} is reachable from the card`);
  }
  // The transport is the host's `/api` Fetch route: a browser fetch with the
  // session credentials, not a per-plugin RPC channel (which this deployment
  // does not mount).
  assert.match(source, /const SETTINGS_PATH = `\/api\/\$\{NS\}`/);
  assert.match(source, /await fetch\(SETTINGS_PATH, \{/);
  assert.match(source, /credentials: "same-origin"/);
  assert.doesNotMatch(source, /rpc\.call\(/, "no call depends on the unmounted channel transport");
  // The pending state is polled from ONE snapshot endpoint, at a cadence that
  // depends on the state — the shape every peer implementation converged on.
  assert.match(source, /const SIGNING_IN_POLL_MS = 1_500/);
  assert.match(source, /const SIGNED_IN_POLL_MS = 60_000/);
  assert.doesNotMatch(source, /setInterval\(/, "polls are scheduled after completion");
  assert.doesNotMatch(source, /login\.state/, "the card no longer needs a second endpoint");
});

test("the fast switch sends only fastMode and refreshes the saved value and write permission", async t => {
  const React = fakeReact(), plugin = await loadClient(React);
  let card;
  const features = { revision: 4, writable: true, imagegen: { enabled: true }, search: { enabled: false } };
  const updates = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { endpoint, args } = JSON.parse(init.body);
    if (endpoint === "preferences.update") {
      updates.push(args);
      Object.assign(features, { fastMode: args.value, writable: false, revision: 5 });
    }
    return Response.json({ ok: true, value: { authenticated: false, notices: [], features } });
  });
  plugin.apply({
    locale: { bind: () => key => key, register: () => () => {} },
    effect(callback) { const dispose = callback(); if (typeof dispose === "function") t.after(dispose); },
    slots: { inject: (_, mount) => (mount(), () => {}), register(options, component) { if (options.name === "settings.section") card = component; } }
  });
  const first = React.render(card, {});
  t.after(() => first.unmount());first.flush();await settle();
  function getSwitch() {
    const tree = React.render(card, {}).tree;
    const label = findByLabel(tree, "fastModeTitle"), hint = findByLabel(tree, "fastModeHint");
    const find = node => node?.props?.id === label.props.htmlFor ? node : node?.children?.map(find).find(Boolean);
    const button = find(tree);
    assert.equal(button.props.role, "switch");
    assert.equal(button.props["aria-describedby"], hint.props.id);
    return button.props;
  }
  const before = getSwitch();
  assert.equal(before["aria-checked"], false);assert.ok(!before.disabled);
  await before.onClick();
  assert.deepEqual(updates, [{ field: "fastMode", value: true, revision: 4 }]);
  const after = getSwitch();
  assert.equal(after["aria-checked"], true);assert.equal(after.disabled, true);
});

test("the card shows a skeleton before the first snapshot, then the account row", async () => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const registrations = [];
  let reply = { ok: true, value: { authenticated: false, signingIn: false, notices: [], prompt: null, document: "/tmp/auth.json" } };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => reply });
  try {
    plugin.apply({
      locale: { bind: () => (key) => key, register: () => () => {} },
      effect: (callback) => callback(),
      slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => registrations.push({ options, component }) }
    });
    const card = registrations.find(({ options }) => options.name === "settings.section").component;

    // Before the first response lands the card is a labelled skeleton, not a
    // misleading "signed out" line.
    const first = React.render(card, {});
    assert.ok(findByType(first.tree, "div"), "a loading placeholder renders");
    first.flush();
    await settle();
    first.unmount();

    reply = { ok: true, value: {
      authenticated: true,
      account: "person@example.com",
      expiresAtIso: "2026-09-24T11:56:00.000Z",
      signingIn: false,
      notices: [],
      prompt: null,
      document: "/tmp/auth.json"
    } };
    const signedIn = React.render(card, {});
    signedIn.flush();
    await settle();
    signedIn.unmount();
    const row = React.render(card, {});
    const rendered = JSON.stringify(row.tree);
    assert.match(rendered, /dshCodexAvatar/, "the account gets an initial avatar");
    assert.match(rendered, /"children":\["P"\]/, "the avatar carries the account's first letter");
    assert.match(rendered, /person@example\.com/, "the account is shown");
    row.unmount();
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test("a running sign-in offers to reopen the authorization page", async () => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const registrations = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, value: {
    authenticated: false,
    signingIn: true,
    phase: "running",
    notices: [{ message: "Open this page to continue signing in", url: "https://auth.example/authorize" }],
    prompt: null,
    document: "/tmp/auth.json"
  } }) });
  try {
    plugin.apply({
      locale: { bind: () => (key) => key, register: () => () => {} },
      effect: (callback) => callback(),
      slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => registrations.push({ options, component }) }
    });
    const card = registrations.find(({ options }) => options.name === "settings.section").component;
    const pass = React.render(card, {});
    pass.flush();
    await settle();
    pass.unmount();
    const view = React.render(card, {});
    const link = findByLabel(view.tree, "reopenAuth");
    assert.ok(link, "the blocked-popup path keeps a direct link");
    assert.equal(link.props.href, "https://auth.example/authorize");
    view.unmount();
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test("account roster distinguishes recovering primary from active backup and confirms removal", async (t) => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const calls = [];
  const pool = { mode: "priority", accounts: [
    { id: "a", label: "A", primary: true, active: false, resetAt: Date.now() + 40000 },
    { id: "b", label: "B", primary: false, active: true }
  ] };
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    const request = JSON.parse(body);
    if (request.endpoint !== "status") calls.push(request);
    if (request.endpoint === "account.prefer") return Response.json({ ok: true, value: { updated: true, active: false } });
    return Response.json({ ok: true, value: { authenticated: true, pool } });
  });
  let card;
  plugin.apply({
    locale: { bind: () => (key, args) => args?.time ? `${key}:${args.time}` : key, register: () => () => {} },
    effect: (callback) => callback(),
    slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => { if (options.name === "settings.section") card = component; } }
  });
  const pass = React.render(card, {});
  pass.flush();
  t.after(() => { pass.unmount(); delete globalThis.window; });
  await settle();
  const { tree } = React.render(card, {});
  assert.match(JSON.stringify(tree), /primary · retryAt:/);
  assert.ok(findByLabel(tree, "A"));
  assert.ok(findByLabel(tree, "B"));
  assert.ok(findByLabel(tree, "active"));
  assert.equal(findByType(tree, "select").props.value, "priority");
  globalThis.window = { confirm: () => false };
  await findByLabel(tree, "remove").props.onClick();
  assert.equal(calls.length, 0);
  globalThis.window.confirm = () => true;
  await findByLabel(tree, "remove").props.onClick();
  await findByLabel(tree, "prefer").props.onClick();
  const pendingPrimary = React.render(card, {});
  assert.match(JSON.stringify(pendingPrimary.tree), /preferPending/);
  await findByType(tree, "select").props.onChange({ target: { value: "sticky" } });
  await findByLabel(tree, "addAccount").props.onClick();
  assert.deepEqual(calls, [
    { endpoint: "account.remove", args: { id: "a" } }, { endpoint: "account.prefer", args: { id: "b" } },
    { endpoint: "account.mode", args: { mode: "sticky" } }, { endpoint: "login.begin", args: { method: "oauth" } }
  ]);
});

test("watcher uses the backend-provided Codex session dropdown and binds/unbinds the choice", async t => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const calls = [];
  let watcher = { available: true, state: "off" };
  let bindError = false;
  const choices = [
    { id: "codex-a", title: "Fix settings", model: "gpt-6.3-astra", running: false },
    { id: "codex-b", title: null, model: "gpt-5", running: true }
  ];
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    const request = JSON.parse(body);
    if (request.endpoint === "status") return Response.json({ ok: true, value: { authenticated: true, watcher } });
    calls.push(request);
    if (request.endpoint === "watcher.sessions") return Response.json({ ok: true, value: { items: choices } });
    if (request.endpoint === "watcher.bind" && bindError) return Response.json({ ok: false, error: { code: "not-codex", message: "private text" } });
    if (request.endpoint === "watcher.bind") watcher = { available: true, state: "waiting", sessionId: request.args.sessionId, resetAt: Date.now() + 40000 };
    if (request.endpoint === "watcher.unbind") watcher = { available: true, state: "off" };
    return Response.json({ ok: true, value: { updated: true } });
  });
  let card;
  plugin.apply({
    locale: { bind: () => (key, args) => args?.label ? `${key}:${args.label}` : key, register: () => () => {} },
    effect: (callback) => callback(),
    slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => { if (options.name === "settings.section") card = component; } }
  });
  const view = () => React.render(card, {}).tree;
  const pass = React.render(card, {});
  pass.flush();
  t.after(() => { pass.unmount(); delete globalThis.window; });
  await settle();
  assert.ok(findByLabel(view(), "watchOff"));
  const choicesRender = React.render(card, {});
  choicesRender.flush();
  await settle();
  const select = findByType(view(), "select");
  assert.equal(select.props.value, "");
  const options = select.children.flatMap((child) => Array.isArray(child) ? child : [child]).filter((child) => child?.type === "option");
  assert.deepEqual(options.map((option) => option.props.value), ["", "codex-a", "codex-b"]);
  assert.match(JSON.stringify(options), /Fix settings · gpt-6\.3-astra/);
  assert.match(JSON.stringify(options), /watchRunning/);
  assert.equal(findByType(view(), "input"), undefined, "there is no session ID text field to fill in by hand");
  select.props.onChange({ target: { value: "codex-a" } });
  globalThis.window = { confirm: () => false };
  await findByLabel(view(), "watchBind").props.onClick();
  assert.equal(calls.filter((call) => call.endpoint === "watcher.bind").length, 0);
  let confirmation = "";
  globalThis.window.confirm = text => { confirmation = text; return true; };
  await findByLabel(view(), "watchBind").props.onClick();
  assert.deepEqual(calls.filter((call) => call.endpoint === "watcher.bind"), [{ endpoint: "watcher.bind", args: { sessionId: "codex-a" } }]);
  assert.match(confirmation, /watchConfirm:Fix settings/);
  await settle();
  assert.ok(findByLabel(view(), "waiting"));
  assert.ok(findByLabel(view(), "retryAt"));
  assert.equal(findByLabel(view(), "watchBind"), undefined);
  assert.match(JSON.stringify(view()), /Fix settings/);
  assert.match(JSON.stringify(view()), /codex-a/);
  await findByLabel(view(), "watchUnbind").props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1), { endpoint: "watcher.unbind", args: { sessionId: "codex-a" } });
  assert.ok(findByLabel(view(), "watchOff"));
  bindError = true;
  findByType(view(), "select").props.onChange({ target: { value: "codex-b" } });
  globalThis.window.confirm = () => true;
  await findByLabel(view(), "watchBind").props.onClick();
  await settle();
  assert.ok(findByLabel(view(), "watchNotCodex"));
  assert.doesNotMatch(JSON.stringify(view()), /private text/);
});

test("the account store refreshes at the primary reset and observes automatic failback", async (t) => {
  const plugin = await loadClient(fakeReact());
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  let polls = 0;
  const store = plugin.createAccountStore(async () => {
    polls++;
    const active = Date.now() >= 13000;
    return { authenticated: true, pool: { accounts: [{ primary: true, active, resetAt: active ? undefined : 13000 }, { active: !active }] } };
  });
  t.after(() => store.dispose());
  store.subscribe(() => {});
  await store.refresh();
  t.mock.timers.tick(2999);
  assert.equal(polls, 1);
  t.mock.timers.tick(1);
  assert.equal(polls, 2);
  await store.refresh();
  assert.equal(store.getSnapshot().status.pool.accounts[0].active, true);
  t.mock.timers.tick(15000);
  assert.equal(polls, 2);
});

test("shared account state deduplicates polls, cancels on final unmount and ignores stale replies", async (t) => {
  const plugin = await loadClient(fakeReact());
  const requests = [];
  const store = plugin.createAccountStore((_endpoint, _args, signal) => new Promise((resolve) => requests.push({ signal, resolve })));
  t.after(() => store.dispose());
  const first = [], second = [];
  const stopFirst = store.subscribe((value) => first.push(value));
  const stopSecond = store.subscribe((value) => second.push(value));
  assert.equal(requests.length, 1);
  const deduplicated = store.refresh();
  assert.equal(requests.length, 1);
  const newer = store.refresh(true);
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve({ authenticated: true, account: "new@example.test" });
  await newer;
  requests[0].resolve({ authenticated: false }); await deduplicated;
  assert.equal(store.getSnapshot().status.account, "new@example.test");
  assert.equal(second.at(-1).status.account, "new@example.test");
  stopFirst();
  const pending = store.refresh();
  assert.equal(requests[2].signal.aborted, false);
  stopSecond();
  assert.equal(requests[2].signal.aborted, true);
  requests[2].resolve({ authenticated: false }); await pending;
  assert.equal(store.getSnapshot().status.authenticated, true);
});

test("account operations are mutually exclusive and a successful refresh preserves action errors", async (t) => {
  const plugin = await loadClient(fakeReact());
  let rejectImport;
  const calls = [];
  const store = plugin.createAccountStore(async (endpoint) => {
    calls.push(endpoint);
    if (endpoint === "status") return { authenticated: true, account: "existing@example.test" };
    if (endpoint === "import") return new Promise((_resolve, reject) => { rejectImport = reject; });
    throw new Error("overlapping mutation");
  });
  t.after(() => store.dispose());
  const stop = store.subscribe(() => {});
  await store.refresh();
  const importing = store.operate("import");
  await store.operate("logout");
  assert.equal(store.getSnapshot().operation, "import");
  assert.ok(!calls.includes("logout"));
  rejectImport(new Error("CLI login unavailable")); await importing;
  assert.equal(store.getSnapshot().operation, null);
  assert.equal(store.getSnapshot().status.authenticated, true);
  assert.equal(store.getSnapshot().actionError, "CLI login unavailable");
  stop();
});

test("a rejected transport surfaces the dictionary key, not an English literal", async () => {
  const React = fakeReact();
  const plugin = await loadClient(React);
  const registrations = [];
  const previousFetch = globalThis.fetch;
  // The host answered, but not with the JSON route's own success envelope.
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  try {
    plugin.apply({
      locale: { bind: () => (key) => key, register: () => () => {} },
      effect: (callback) => callback(),
      slots: { inject: (_name, mount) => (mount(), () => {}), register: (options, component) => registrations.push({ options, component }) }
    });
    const card = registrations.find(({ options }) => options.name === "settings.section").component;
    const pass = React.render(card, {});
    pass.flush();
    await settle();
    const rendered = JSON.stringify(React.render(card, {}).tree);
    assert.match(rendered, /requestFailed/, "the failure text comes from the locale dictionary");
    assert.doesNotMatch(rendered, /Codex settings request failed/, "no English literal leaks into the card");
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});
