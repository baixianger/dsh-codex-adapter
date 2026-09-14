import assert from "node:assert/strict";
import test from "node:test";
import { createUsageService, parseUsage } from "../lib/usage.js";
const payload = { plan_type: "pro", rate_limit: { primary_window: { used_percent: 12.5, limit_window_seconds: 18000, reset_at: 1800000000 }, secondary_window: { used_percent: 99, limit_window_seconds: 604800 } }, access_token: "should-never-cross", credits: { has_credits: true, unlimited: false, balance: "42.25" } };
const settle = () => new Promise((resolve) => setImmediate(resolve));
test("usage displays remaining allowance and preserves unknowns without leaking extra fields", () => {
  const result = parseUsage(payload);
  assert.equal(result.plan, "pro");
  assert.equal(result.rateLimits[0].windows[0].remainingPercent, 87.5);
  assert.equal(result.rateLimits[0].windows[0].resetAt, 1800000000000);
  assert.equal(result.rateLimits[0].windows[1].resetAt, undefined);
  assert.equal(result.credits.balance, "42.25");
  assert.doesNotMatch(JSON.stringify(result), /should-never-cross/);
  assert.deepEqual(parseUsage({ rate_limit: { primary_window: { used_percent: null, limit_window_seconds: 18000 } } }).rateLimits, []);
});
test("usage requests are bounded, shared, cached and invalidated across accounts", async (t) => {
  let credential = { type: "oauth", accountId: "one", refresh: "private-refresh" };
  let resolve, calls = 0, clock = 0;
  const service = createUsageService({ store: { read: async () => credential }, models: { getAuth: async () => ({ auth: { apiKey: "private-access" } }) }, now: () => clock,
    requestFetch: async (url, init) => {
      calls++;
      assert.equal(url, "https://chatgpt.com/backend-api/wham/usage");
      assert.equal(init.headers.authorization, "Bearer private-access");
      assert.equal(init.redirect, "error");
      assert.ok(init.signal);
      return new Promise((done) => { resolve = () => done({ ok: true, json: async () => payload }); });
    }
  });
  t.after(() => service.dispose());
  assert.equal((await service.snapshot()).state, "loading");
  await settle();
  await service.snapshot(); assert.equal(calls, 1);
  resolve(); await settle();
  assert.equal((await service.snapshot()).rateLimits[0].windows[0].remainingPercent, 87.5);
  assert.equal(calls, 1);
  clock = 61000;
  assert.equal((await service.snapshot()).refreshing, true);
  await settle(); assert.equal(calls, 2);
  const old = resolve;
  credential = { ...credential, accountId: "two" };
  assert.equal((await service.snapshot()).state, "loading");
  old(); await settle();
  assert.equal((await service.snapshot()).state, "loading", "old-account result never appears for the new account");
  resolve(); await settle();
  assert.equal((await service.snapshot()).state, "ready");
});
test("quota transport failures retain the account and expose no raw error details", async (t) => {
  const service = createUsageService({ store: { read: async () => ({ type: "oauth", accountId: "one", refresh: "r" }) }, models: { getAuth: async () => ({ auth: { apiKey: "private" } }) }, requestFetch: async () => { throw new Error("Bearer private"); } });
  t.after(() => service.dispose());
  await service.snapshot(); await settle();
  assert.deepEqual(await service.snapshot(), { state: "unavailable", refreshing: false });
});
