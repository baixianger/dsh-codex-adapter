import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { createAccounts } from '../lib/accounts.js';
import { createPool } from '../lib/pool.js';
import { probeQuota } from '../lib/usage.js';
import { createCodexAdapter, OPENAI_CODEX_PROVIDER as provider } from '../lib/index.js';
import { installAccountRouting } from '../lib/route.js';

async function setup(t, count = 2) {
  const start = 1800000000000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  let raw;
  const records = {
    read: async () => raw,
    async modify(_, fn) { raw = await fn(raw) ?? raw; return raw; },
    async delete() { raw = undefined; }
  };
  const accounts = createAccounts(records);
  async function add(accountId) {
    await accounts.loginStore.modify(provider, async () => ({ type: 'oauth', accountId, access: `test-${accountId}`, refresh: `fake-${accountId}`, expires: start + 3600000 }));
  }
  for (const id of ['A', 'B', 'C'].slice(0, count)) await add(id);
  const checks = [];
  const results = new Map();
  const make = () => {
    const pool = createPool(accounts, async id => {
      checks.push(id);
      assert.equal((await pool.store.read(provider)).accountId, (await accounts.forAccount(id).read(provider)).accountId);
      return results.has(id) ? results.get(id) : { available: true };
    });
    t.after(() => pool.dispose());
    return pool;
  };
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  return { pool: make(), accounts, add, make, checks, results, start, tick, ids: (await accounts.readSettings()).order };
}

test('priority: real prepared adapter fails over, then timer confirms A without a request or settings poll', async t => {
  const { pool, checks, results, start, tick, ids: [a, b] } = await setup(t);
  const { adapter } = createCodexAdapter({ store: pool.store, env: {} });
  installAccountRouting(adapter, pool);
  const [{ id: model }] = await adapter.listModels(provider);
  const calls = [];
  const usage = { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0 };
  adapter.current().models.streamSimple = async function* (model, context, args) {
    calls.push(args.apiKey);
    if (calls.length === 1) {
      args.onResponse({ status: 429, headers: {} });
      yield { type: 'error', error: { content: [], usage, stopReason: 'error', errorMessage: 'You have hit your ChatGPT usage limit. Try again in ~2 min.' } };
    } else yield { type: 'done', message: { api: model.api, model: model.id, provider, content: [], stopReason: 'stop', usage } };
  };
  const prepared = await adapter.prepareCall(provider, model);
  const send = () => Array.fromAsync(prepared.stream({ provider, model, messages: [] }));
  results.set(a, { available: false, resetAt: start + 120000 });
  await send();
  assert.equal(await pool.current(), b);
  await tick(59999);
  assert.deepEqual(checks, []);
  await tick(1);
  assert.deepEqual(checks, [a]);
  assert.equal(await pool.current(), b);
  await tick(59999);
  assert.deepEqual(checks, [a]);
  results.set(a, { available: true });
  await tick(1);
  assert.deepEqual(checks, [a, a]);
  assert.equal(await pool.current(), a);
  await send();
  assert.deepEqual(calls, ['test-A', 'test-B', 'test-A']);
});

test('priority: an official early reset returns to primary after bounded background checks without another model request', async t => {
  const { pool, checks, results, start, tick, ids: [a, b] } = await setup(t);
  await pool.exhaust(a, start + 4 * 3600000);
  results.set(a, { available: false, resetAt: start + 4 * 3600000 });
  assert.equal(await pool.acquire(), b);
  await tick(59999);
  assert.deepEqual(checks, []);
  await tick(1);
  assert.deepEqual(checks, [a]);
  assert.equal(await pool.current(), b);
  assert.equal((await pool.snapshot()).accounts[0].resetAt, start + 4 * 3600000);
  results.set(a, { available: true });
  await tick(60000);
  assert.deepEqual(checks, [a, a]);
  assert.equal(await pool.current(), a);
  assert.equal((await pool.snapshot()).accounts[0].resetAt, undefined);
});

test('sticky stays on the fallback and does not poll the skipped primary early', async t => {
  const { pool, checks, start, tick, ids: [a, b] } = await setup(t);
  await pool.setMode('sticky');
  await pool.exhaust(a, start + 4 * 3600000);
  assert.equal(await pool.acquire(), b);
  await tick(60000);
  assert.deepEqual(checks, []);
  assert.equal(await pool.current(), b);
});

test('Make primary checks a cooled account immediately and switches only on positive evidence', async t => {
  const { pool, checks, results, start, ids: [a, b] } = await setup(t);
  await pool.exhaust(a, start + 4 * 3600000);
  assert.equal(await pool.acquire(), b);
  results.set(a, { available: false, resetAt: start + 4 * 3600000 });
  assert.equal(await pool.prefer(a), false);
  assert.deepEqual(checks, [a]);
  assert.equal(await pool.current(), b);
  assert.equal((await pool.snapshot()).accounts[0].primary, true);
  results.set(a, { available: true });
  assert.equal(await pool.prefer(a), true);
  assert.deepEqual(checks, [a, a]);
  assert.equal(await pool.current(), a);
  assert.equal((await pool.snapshot()).accounts[0].resetAt, undefined);
  assert.equal(await pool.prefer(b), true);
  assert.deepEqual(checks, [a, a]);
  assert.equal(await pool.current(), b);
});

test('all exhausted: simultaneous requests resume once on earliest recovery; abort removes only one waiter', async t => {
  const { pool, start, tick, checks, ids: [a, b] } = await setup(t);
  await pool.exhaust(a, start + 9000);
  await pool.exhaust(b, start + 2000);
  const controller = new AbortController();
  const cancelled = pool.acquire(controller.signal);
  const requests = Promise.all([pool.acquire(), pool.acquire()]);
  await tick(1000);
  assert.ok((await pool.snapshot()).accounts.every(row => !row.active));
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  await tick(1000);
  assert.deepEqual(await requests, [b, b]);
  assert.deepEqual(checks, [b]);
  await tick(7000);
  assert.equal(await pool.acquire(), a);
});

test('restored deadlines: failed probe does not preempt B, later confirmed quota returns to A', async t => {
  const { pool, make, results, start, tick, ids: [a, b] } = await setup(t);
  await pool.exhaust(a, start + 1000);
  pool.dispose();
  const restored = make();
  results.set(a, undefined);
  await restored.schedule();
  await tick(1000);
  assert.equal(await restored.acquire(), b);
  results.set(a, { available: false, resetAt: start + 90000 });
  await tick(60000);
  assert.equal((await restored.snapshot()).accounts[0].resetAt, start + 90000);
  results.delete(a);
  await tick(29000);
  assert.equal(await restored.acquire(), a);
});

test('sticky persists selected fallback, manual waits for preferred account, adding and changing priority wake waiters', async t => {
  const { pool, start, tick, ids: [a, b] } = await setup(t);
  await pool.setMode('sticky');
  await pool.exhaust(a, start + 2000);
  assert.equal(await pool.acquire(), b);
  await tick(2000);
  assert.equal(await pool.acquire(), b);
  await pool.setMode('manual');
  await pool.exhaust(a, start + 10000);
  const waiting = pool.acquire();
  await flush();
  assert.ok((await pool.snapshot()).accounts.every(row => !row.active));
  await pool.prefer(b);
  assert.equal(await waiting, b);
  await pool.remove(b);
  await pool.setMode('priority');
  const pending = pool.acquire();
  await flush();
  pool.dispose();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('single account waits and resumes; adding a backup wakes a second wait immediately', async t => {
  const { pool, add, tick, ids: [a] } = await setup(t, 1);
  await pool.exhaust(a);
  const first = pool.acquire();
  await tick(60000);
  assert.equal(await first, a);
  await pool.exhaust(a);
  const waiting = pool.acquire();
  await flush();
  await add('B');
  await pool.schedule();
  assert.notEqual(await waiting, a);
});

test('probe isolates base windows and accepts only matching credentials', async () => {
  const store = { read: async () => ({ accountId: 'A', access: 'fake' }) };
  const models = { getAuth: async () => ({ auth: { apiKey: 'fake' } }) };
  const window = (used_percent, reset_at) => ({ used_percent, reset_at, limit_window_seconds: 18000 });
  const query = limit => probeQuota(store, models, undefined, async (_, { headers }) => {
    assert.equal(headers['chatgpt-account-id'], 'A');
    return Response.json({ rate_limit: limit, additional_rate_limits: [{ metered_feature: 'image', rate_limit: { primary_window: window(100, 999) } }] });
  });
  assert.deepEqual(await query({ primary_window: window(100, 12), secondary_window: window(100, 95) }), { available: false, resetAt: 95000 });
  assert.deepEqual(await query({ primary_window: window(10, 12) }), { available: true });
  assert.equal(await query({}), undefined);
  store.read = async () => ({ accountId: 'B', access: 'other' });
  assert.equal(await query({ allowed: true }), undefined);
});
