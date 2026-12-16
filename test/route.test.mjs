import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";
import { createCodexAdapter, OPENAI_CODEX_PROVIDER as provider } from "../lib/index.js";
import { installAccountRouting } from "../lib/route.js";

const options = { provider, messages: [], sessionId: "same-session" };
const quota = { type: "finish", reason: { kind: "error", failure: { message: "usage_limit_reached" } } };
const text = { type: "text-delta", index: 0, text: "hello" };
const friendly = "You have hit your ChatGPT usage limit (plus plan).";

function fixture() {
  const scope = new AsyncLocalStorage();
  const pool = {
    current: "A", exhausted: [],
    async acquire() { return this.current; },
    run: (id, fn) => scope.run(id, fn),
    async exhaust(id, reset) {
      this.exhausted.push([id, reset]);
      this.current = "B";
    }
  };
  return { pool, account: () => scope.getStore() };
}

function fake(pool, stream) {
  return installAccountRouting({ stream, async prepareCall() { return { stream }; } }, pool);
}

test("real PiAiAdapter retries zero-output usage + finish under a new key and returns to A on the next request", async () => {
  const { pool, account } = fixture();
  const store = {
    read: async () => ({ type: "oauth", access: `test-${account()}`, refresh: "test", expires: Date.now() + 3600000 }),
    modify: async (_, fn) => fn(await store.read())
  };
  const { adapter } = createCodexAdapter({ store, env: {} });
  const [{ id: model }] = await adapter.listModels(provider);
  const calls = [];
  const usage = { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0 };
  adapter.current().models.streamSimple = async function* (model, context, args) {
    calls.push([account(), args.apiKey, args.sessionId]);
    if (calls.length === 1) {
      args.onResponse({ status: 429, headers: {} });
      yield { type: "error", error: { content: [], usage, stopReason: "error", errorMessage: `${friendly} Try again in ~3 min.` } };
      return;
    }
    yield { type: "text_delta", contentIndex: 0, delta: "hello" };
    yield { type: "done", message: { api: model.api, model: model.id, provider, content: [{ type: "text", text: "hello" }], stopReason: "stop", usage } };
  };
  installAccountRouting(adapter, pool);
  const prepared = await adapter.prepareCall(provider, model);
  const before = Date.now();
  const result = await Array.fromAsync(prepared.stream({ ...options, model }));
  assert.deepEqual(result.map(c => c.type), ["text-delta", "usage", "finish"]);
  assert.equal(pool.exhausted.length, 1);
  assert.equal(pool.exhausted[0][0], "A");
  assert.ok(pool.exhausted[0][1] >= before + 180000 && pool.exhausted[0][1] <= Date.now() + 180000);
  pool.current = "A";
  await Array.fromAsync(adapter.stream({ ...options, model }));
  assert.deepEqual(calls.map(c => c.slice(0, 2)), [["A", "test-A"], ["B", "test-B"], ["A", "test-A"]]);
  assert.notEqual(calls[0][2], calls[1][2]);
  assert.equal(calls[0][2], calls[2][2]);
  assert.equal(account(), undefined);
});

test("after any content or output tokens, park the account without replaying", async () => {
  for (const first of [text, { type: "block-start", blockType: "tool-call" }, { type: "usage", usage: { outputTokens: 1 } }]) {
    const { pool, account } = fixture();
    const adapter = fake(pool, async function* () {
      assert.equal(account(), "A");
      yield first;
      assert.equal(account(), "A");
      yield quota;
    });
    assert.deepEqual(await Array.fromAsync(adapter.stream(options)), [first, quota]);
    assert.deepEqual(pool.exhausted, [["A", undefined]]);
  }
});

test("ambiguous 429 requires independent subscription usage confirmation; other errors pass through", async () => {
  for (const [message, confirm, retries] of [[friendly, false, 0], [friendly, true, 1], ["rate_limit_exceeded", true, 0]]) {
    const { pool, account } = fixture();
    const reset = Date.now() + 60000;
    pool.confirmExhausted = async id => { assert.equal(id, "A"); return confirm ? reset : undefined; };
    const failure = { type: "finish", reason: { kind: "error", failure: { status: 429, message } } };
    const adapter = fake(pool, async function* () { yield account() === "A" ? failure : text; });
    assert.deepEqual(await Array.fromAsync(adapter.stream(options)), [retries ? text : failure]);
    assert.deepEqual(pool.exhausted, retries ? [["A", reset]] : []);
  }
});

test("the observed Codex usage-limit wording is confirmed before trying the backup account", async () => {
  for (const [confirm, retries] of [[false, 0], [true, 1]]) {
    const { pool, account } = fixture();
    const reset = Date.now() + 60000;
    pool.confirmExhausted = async (id) => {
      assert.equal(id, "A");
      return confirm ? reset : undefined;
    };
    const failure = { type: "finish", reason: { kind: "error", failure: {
      code: "PI_AI_ERROR", message: "Codex error: The usage limit has been reached"
    } } };
    const adapter = fake(pool, async function* () { yield account() === "A" ? failure : text; });
    assert.deepEqual(await Array.fromAsync(adapter.stream(options)), [retries ? text : failure]);
    assert.deepEqual(pool.exhausted, retries ? [["A", reset]] : []);
  }
});

test("a thrown quota error closes A before B and isolates replay signatures without mutating history", async () => {
  const { pool, account } = fixture();
  const seen = [];
  const closed = [];
  const state = { response: { kind: "pi-ai", provider } };
  const adapter = fake(pool, async function* (request) {
    try {
      if (account() === "B") assert.deepEqual(closed, ["A", "A"]);
      seen.push(request.messages[0]?.source.replayState);
      if (seen.length === 2) throw new Error('{"type":"usage_limit_reached","resets_at":2000000000}');
      yield { type: "finish", reason: { kind: "stop" }, replayState: state };
    } finally { closed.push(account()); }
  });
  const [{ replayState }] = await Array.fromAsync(adapter.stream(options));
  const messages = [{ role: "assistant", source: { replayState } }];
  await Array.fromAsync(adapter.stream({ ...options, messages }));
  assert.deepEqual(seen, [undefined, replayState, undefined]);
  assert.deepEqual(closed, ["A", "A", "B"]);
  assert.deepEqual(pool.exhausted, [["A", 2000000000000]]);
  assert.equal(messages[0].source.replayState, replayState);
});

test("abort while waiting after quota closes the failed stream and starts no second attempt", async () => {
  const { pool, account } = fixture();
  const controller = new AbortController();
  const closed = [];
  const adapter = fake(pool, async function* () {
    try { yield quota; } finally { closed.push(account()); }
  });
  pool.acquire = async signal => {
    if (pool.current === "B") {
      assert.deepEqual(closed, ["A"]);
      controller.abort();
      signal.throwIfAborted();
    }
    return pool.current;
  };
  await assert.rejects(Array.fromAsync(adapter.stream({ ...options, signal: controller.signal })), { name: "AbortError" });
  assert.deepEqual(closed, ["A"]);
});
