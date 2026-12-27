import assert from "node:assert/strict";
import test from "node:test";
import * as zlib from "node:zlib";
import { Config, createCodexAdapter } from "../lib/index.js";

const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "offline" } };
const apiKey = `fixture.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture`;
const context = { messages: [{ role: "user", content: "offline", timestamp: 0 }] };
const store = {
  read: async () => ({ type: "oauth", access: apiKey, refresh: "fixture", expires: Date.now() + 3600000 }),
  modify: async (_, fn) => fn(await store.read())
};
const build = fastMode => createCodexAdapter({ store, env: {}, fastMode });

// Capture the bytes handed to fetch, after pi-ai's payload callback and compression.
async function request(built, { id = "gpt-6.3-astra", method = "streamSimple", ...overrides } = {}) {
  const model = (await built.provider.getAllModels()).find(item => item.id === id);
  assert.ok(model, id);
  let body, seenHeaders, calls = 0;
  const options = Object.freeze({
    apiKey, transport: "sse", maxRetries: 0, sessionId: "offline-session", maxTokens: 123,
    headers: { "x-fixture": "offline" }, toolChoice: "none", reasoning: "high",
    onPayload: async payload => ({ ...payload, metadata: { source: "fixture" } }),
    async fetch(_url, init) {
      calls++;
      seenHeaders = new Headers(init.headers);
      body = JSON.parse(seenHeaders.get("content-encoding") === "zstd" ? zlib.zstdDecompressSync(init.body) : init.body);
      const event = { type: "response.completed", response: {
        id: "offline", status: "completed", service_tier: "default",
        usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 }
      } };
      return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
    ...overrides
  });
  const result = await built.adapter.current().models[method](model, context, options).result();
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(calls, 1);
  assert.equal(seenHeaders.get("x-fixture"), "offline");
  assert.equal(body.metadata.source, "fixture");
  return { body, usage: result.usage };
}

test("Fast defaults off, changes only the wire tier and uses pi-ai priority estimates", async () => {
  assert.equal(Config({}).fastMode.get(), false);
  assert.equal(Config({ fastMode: true }).fastMode.get(), true);
  const built = build();
  const standard = await request(built);
  assert.ok(!Object.hasOwn(standard.body, "service_tier"));
  assert.equal(standard.body.reasoning.effort, "high");
  assert.equal(standard.body.max_output_tokens, 123);
  assert.equal(standard.body.tool_choice, "none");
  built.applySettings({ fastMode: true });
  const fast = await request(built);
  assert.deepEqual(fast.body, { ...standard.body, service_tier: "priority" });
  assert.ok(standard.usage.cost.total > 0);
  assert.equal(fast.usage.cost.total, standard.usage.cost.total * 2);
  assert.equal(fast.usage.totalTokens, standard.usage.totalTokens);
  built.applySettings({ displayName: "Renamed" });
  assert.equal((await request(built)).body.service_tier, "priority");
  built.applySettings({ fastMode: false });
  assert.deepEqual((await request(built)).body, standard.body);
});

test("Fast is adapter-local, respects caller options and skips unsupported models", async () => {
  const built = build(true);
  for (const id of ["gpt-6-astra", "gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]) {
    assert.equal((await request(built, { id })).body.service_tier, "priority", id);
  }
  assert.equal((await request(built, { id: "gpt-5.6-sol" })).body.service_tier, undefined);
  assert.equal((await request(build("true"))).body.service_tier, undefined);
  assert.equal((await request(built, { serviceTier: "default" })).body.service_tier, "default");
  const direct = await request(built, { method: "stream", reasoningEffort: "medium" });
  assert.equal(direct.body.service_tier, "priority");
  assert.equal(direct.body.reasoning.effort, "medium");
  for (const reasoning of [undefined, "off", "max"]) {
    const normal = await request(build(false), { reasoning });
    assert.deepEqual((await request(built, { reasoning })).body, { ...normal.body, service_tier: "priority" });
  }
});
