import assert from "node:assert/strict";
import test from "node:test";
import { createWatchHost } from "../lib/watch-host.js";

const id = "target-session";
const selected = { provider: "openai-codex", model: "test-model" };
const paused = { kind: "error", error: { code: "CODEX_QUOTA_PAUSED", message: "Waiting for reset" } };

function fixture() {
  const seen = [], messages = [], flushed = [], log = [];
  const append = (type, data) => log.push({ type, data, seq: log.length, time: log.length + 100 });
  append("turn/start", { turn: 1 });
  append("step/start", { turn: 1, step: 1 });
  append("user/message", { source: { kind: "user" } });
  append("request/header", { header: { config: selected } });
  const session = {
    id, header: { id, createdAt: 10 }, inheritedEventCount: 0,
    get seq() { return log.length; },
    requestHeader: () => log.findLast(event => event.type === "request/header")?.data.header,
    readEvents: async (start, end) => log.slice(start, end)
  };
  const agent = {
    session, id, status: "running", model: { current: () => selected }, inbox: { nextStep: [], nextTurn: [] },
    steer(message) {
      messages.push(message);
      this.inbox.nextStep.push(message);
      append("agent/inbox/spliced", { target: "next-step", inserted: [message] });
      this.status = "running";
    }
  };
  function finish(reason = paused) {
    append("assistant/attempt", { turn: 1, step: 1, stream: [] });
    append("step/end", { turn: 1, step: 1 });
    append("turn/end", { turn: 1, reason });
    agent.status = "idle";
  }
  let live = agent;
  const services = {
    agents: {
      get: key => key === id ? live : undefined,
      withoutInitiator: fn => fn(), currentInitiator: () => live,
      turnBoundaryOf: () => ({
        lastTurn: log.findLast(event => event.type === "turn/start").data.turn,
        openTurnStartSeq: log.findLast(event => event.type.startsWith("turn/"))?.type === "turn/start" ? 0 : null,
        lastStepStartSeq: log.findLast(event => event.type === "step/start")?.seq ?? null
      })
    },
    sessionController: { async resolveAgent(key) {
      seen.push(key);
      if (key !== id) return { error: { code: "session/not-found" } };
      live = { ...agent };
      return { agent: live };
    } },
    sessions: { flush: async item => { flushed.push(item.id); return true; } }
  };
  return { host: createWatchHost({ get: key => services[key] }), services, agent, append, finish,
    unload: () => { live = undefined; }, seen, messages, flushed };
}

test("only resolve an exact requested id; missing, blank and unrequested cold sessions are not created", async () => {
  const { host, unload, seen } = fixture();
  assert.equal(host.currentSessionId(), id);
  unload();
  assert.equal(await host.inspect(id), undefined);
  assert.equal(await host.inspect(" ", { load: true }), undefined);
  assert.deepEqual(seen, []);
  assert.equal(await host.inspect("absent", { load: true }), undefined);
  assert.deepEqual(seen, ["absent"]);
  assert.equal((await host.inspect(id, { load: true })).provider, selected.provider);
  assert.deepEqual(seen, ["absent", id]);
});

test("session menu lists only ordinary Codex-driven sessions without loading or monitoring them", async () => {
  const { host, services, seen } = fixture();
  const selection = (provider, model) => ({ provider, model });
  const item = (sessionId, value, extra = {}) => ({
    sessionId, updatedAt: 10, running: false, blank: false, origin: "user",
    projections: { kind: "cached", asOfSeq: 1, values: {
      title: `Title ${sessionId}`, modelSelection: { next: value, lastUsed: value }
    } }, ...extra
  });
  services.sessionController.list = async (request, signal) => {
    assert.deepEqual(request, {});
    assert.ok(signal instanceof AbortSignal);
    return { items: [
      item("codex-live", selection("openai-codex", "gpt-live"), { running: true }),
      item("codex-pending", selection("openai-codex", "gpt-next"), {
        projections: { values: { title: "", modelSelection: {
          next: selection("openai-codex", "gpt-next"), lastUsed: selection("deepseek", "deepseek-chat")
        } } }
      }),
      { sessionId: "codex-last-used", updatedAt: 10, projections: { values: {
        title: "From history", modelSelection: { lastUsed: selection("openai-codex", "gpt-old") }
      } } },
      item("deepseek", selection("deepseek", "deepseek-chat")),
      item("switched", { next: selection("deepseek", "deepseek-chat"), lastUsed: selection("openai-codex", "gpt") }),
      item("subagent", selection("openai-codex", "gpt"), { origin: "subagent" }),
      item("side", selection("openai-codex", "gpt"), { origin: "side" }),
      item("blank", selection("openai-codex", "gpt"), { blank: true }),
      item("migration", selection("openai-codex", "gpt"), { formatStatus: "migration-required" }),
      { sessionId: "unknown", projections: { values: {} } }
    ] };
  };
  const choices = await host.listSessions(new AbortController().signal);
  assert.deepEqual(choices, [
    { id: "codex-live", title: "Title codex-live", model: "gpt-live", running: true },
    { id: "codex-pending", title: null, model: "gpt-next", running: false },
    { id: "codex-last-used", title: "From history", model: "gpt-old", running: false }
  ]);
  assert.deepEqual(seen, [], "listing never resolves or loads a session");
});

test("one cold restore, plugin-origin steer and flush per exact failed step, including crash closers", async () => {
  for (const reason of [paused, { kind: "interrupted" }, { kind: "aborted", reason: { kind: "disposed" } },
    { kind: "error", error: { code: "UNKNOWN", message: "Error: CODEX_QUOTA_PAUSED: no capacity" } }]) {
    const { host, unload, seen, finish, messages, flushed } = fixture();
    const before = await host.inspect(id);
    assert.equal(before.idle, false);
    assert.equal(before.stopped, false);
    assert.ok(before.marker);
    assert.equal(await host.steer(id, before.marker, "resume"), false);
    finish(reason);
    assert.deepEqual(await host.inspect(id), { ...before, idle: true });
    unload();
    assert.equal(await host.steer(id, before.marker, "resume"), true);
    assert.equal(await host.steer(id, before.marker, "resume"), false);
    assert.deepEqual(seen, [id]);
    assert.deepEqual(flushed, [id]);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].id);
    assert.deepEqual(messages[0].source, { kind: "plugin:dsh-codex-adapter", marker: before.marker });
    assert.deepEqual(messages[0].content, [{ type: "text", text: "resume" }]);
  }
});

test("normal completion, quota-like unrelated failures and explicit cancellations are terminal", async () => {
  for (const reason of [{ kind: "completed" }, { kind: "blocked" }, { kind: "max-tokens" },
    { kind: "error", error: { code: "usage_limit_reached", status: 429, message: "out of quota" } },
    ...["user", "hook", "parent", "legacy"].map(kind => ({ kind: "aborted", reason: { kind } }))]) {
    const { host, finish, messages } = fixture();
    const { marker } = await host.inspect(id);
    finish(reason);
    assert.equal((await host.inspect(id)).stopped, true);
    assert.equal(await host.steer(id, marker, "resume"), false);
    assert.equal(messages.length, 0);
  }
});

test("fail closed on changed route, new turn, input, pending queues, output or stale marker", async () => {
  for (const mutate of [
    ({ agent }) => { agent.model.current = () => ({ ...selected, provider: "other" }); },
    ({ agent }) => { agent.model.current = () => ({ ...selected, model: "other" }); },
    ({ agent }) => { agent.session.requestHeader = () => ({ config: { ...selected, provider: "other" } }); },
    ({ agent }) => { agent.session.inheritedEventCount = 4; },
    ({ agent }) => { agent.inbox.nextStep.push({}); },
    ({ agent }) => { agent.inbox.nextTurn.push({}); },
    ({ append }) => { append("model/selection", selected); },
    ({ append }) => { append("user/message", {}); },
    ({ append }) => { append("agent/inbox/spliced", {}); },
    ({ append }) => { append("assistant/message", {}); },
    ({ append }) => { append("turn/start", { turn: 2 }); append("step/start", { turn: 2, step: 1 }); append("turn/end", { turn: 2, reason: paused }); }
  ]) {
    const f = fixture();
    const { marker } = await f.host.inspect(id);
    f.finish();
    mutate(f);
    assert.equal(await f.host.steer(id, marker, "resume"), false);
    assert.equal(f.messages.length, 0);
  }
});

test("guard runs after load; changing log or disposing while reading prevents delivery", async () => {
  const { host, agent, finish, append, unload, messages } = fixture();
  const { marker } = await host.inspect(id);
  finish();
  let armed = true;
  const send = host.steer(id, marker, "resume", () => armed);
  armed = false;
  assert.equal(await send, false);
  const read = agent.session.readEvents;
  agent.session.readEvents = (...args) => { append("user/message", {}); return read(...args); };
  assert.equal(await host.steer(id, marker, "resume"), false);
  agent.session.readEvents = (...args) => { unload(); return read(...args); };
  assert.equal(await host.steer(id, marker, "resume"), false);
  assert.equal(messages.length, 0);
});

test("concurrent sends admit at most one, even if its flush fails", async () => {
  const { host, finish, services, messages } = fixture();
  const { marker } = await host.inspect(id);
  finish();
  services.sessions.flush = async () => { throw new Error("offline"); };
  const send = () => host.steer(id, marker, "resume");
  assert.deepEqual(await Promise.all([send(), send()]), [true, false]);
  assert.equal(messages.length, 1);
});
