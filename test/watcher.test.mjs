import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { markAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { createWatcher, installWatcher, watchDomain } from '../lib/watcher.js';
import { installAccountRouting } from '../lib/route.js';
import { createPool } from '../lib/pool.js';
import { createAccounts } from '../lib/accounts.js';

const sessionId = 'single-session';
const provider = 'openai-codex';
const model = 'gpt-test';
const options = { provider, model, sessionId, messages: [] };
const start = 1800000000000;
function fixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  let value = { state: 'off' };
  const global = { get: () => value, async set(next) { value = structuredClone(next); } };
  const info = { provider, model, marker: 'step-1', idle: false, stopped: false };
  const calls = [], sent = [];
  const host = {
    async inspect(id, opts) { calls.push([id, opts?.load]); return id === sessionId ? { ...info } : undefined; },
    async steer(id, marker, text, guard) {
      assert.equal(value.state, 'paused', 'must persist claim before delivery');
      if (!guard()) return false;
      sent.push({ id, marker, text });
      return true;
    }
  };
  const capacity = { eligible: ['A'], resetAt: start + 5000 };
  const pool = { capacity: async () => ({ ...capacity }), verify: async id => id === 'A' };
  const mount = () => {
    const watcher = createWatcher(global, host, pool);
    t.after(() => watcher.dispose());
    return watcher;
  };
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  const recover = async () => { info.idle = true; capacity.active = 'A'; await tick(5000); };
  return { watcher: mount(), mount, global, info, calls, sent, pool, capacity, host, tick, recover };
}

test('off by default; exact ID, no lookup on a second bind or foreign quota event; DeepSeek and unknown drivers rejected', async t => {
  const { watcher, info, calls, global } = fixture(t);
  assert.deepEqual(await watcher.snapshot(), { available: true, state: 'off' });
  assert.equal(await watcher.park(options), false);
  for (const id of ['', '*', '../secret', 'a,b', ' ']) await assert.rejects(watcher.bind(id), { code: 'not-found' });
  assert.deepEqual(calls, []);
  for (const other of ['deepseek', 'openai', '', undefined]) {
    info.provider = other;
    await assert.rejects(watcher.bind(sessionId), { code: 'not-codex' });
  }
  info.provider = provider;
  const pending = [watcher.bind(sessionId), watcher.bind('other')];
  await pending[0];
  await assert.rejects(pending[1], { code: 'already-bound' });
  assert.equal(await watcher.park({ ...options, sessionId: 'other' }), false);
  assert.equal(await watcher.park({ ...options, provider: 'deepseek' }), false);
  assert.equal(await watcher.park({ ...options, model: 'stale' }), false);
  assert.ok(calls.every(([id]) => id === sessionId));
  assert.deepEqual(global.get(), { sessionId, state: 'watching' });
});

test('persist only the selected turn; restart wakes it exactly once after a successful quota probe', async t => {
  const { watcher, mount, sent, global, tick, info, capacity, pool } = fixture(t);
  await watcher.bind(sessionId);
  assert.equal(await watcher.park({ ...options, messages: [{ secret: 'private' }] }), true);
  assert.ok(!JSON.stringify(global.get()).includes('private'));
  assert.equal((await watcher.snapshot()).resetAt, start + 5000);
  await watcher.dispose();
  const restored = mount();
  info.idle = true;
  capacity.active = 'A';
  pool.verify = async () => false;
  await tick(5000);
  assert.equal(sent.length, 0);
  pool.verify = async () => true;
  await tick(60000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, sessionId);
  assert.equal(sent[0].marker, 'step-1');
  assert.equal((await restored.snapshot()).state, 'watching');
  await restored.dispose();
  mount();
  await tick(3600000);
  assert.equal(sent.length, 1);
});

for (const [label, change] of Object.entries({
  'driver changed': f => { f.info.provider = 'deepseek'; },
  'new user turn': f => { f.info.marker = 'step-2'; },
  'stop or completion': f => { f.info.stopped = true; },
  'account replaced': f => { f.capacity.eligible = ['B']; f.capacity.active = 'B'; },
  'already running': f => { f.info.idle = false; },
  'unbound': f => f.watcher.unbind(sessionId)
})) test(`no automated message after ${label}`, async t => {
  const f = fixture(t);
  await f.watcher.bind(sessionId);
  await f.watcher.park(options);
  f.info.idle = true;
  f.capacity.active = 'A';
  await change(f);
  await f.tick(5000);
  assert.deepEqual(f.sent, []);
});

test('unsubscribe during a pending delivery invalidates the last synchronous guard', async t => {
  const f = fixture(t);
  const deliver = f.host.steer;
  const barrier = Promise.withResolvers();
  f.host.steer = async (...args) => { await barrier.promise; return deliver(...args); };
  await f.watcher.bind(sessionId);
  await f.watcher.park(options);
  await f.recover();
  const done = f.watcher.unbind(sessionId);
  barrier.resolve();
  await done;
  assert.deepEqual(f.sent, []);
  assert.equal(f.global.get().state, 'off');
});

test('ambiguous delivery never replays after remount', async t => {
  const f = fixture(t);
  let attempts = 0;
  f.host.steer = async () => { attempts++; throw new Error('lost acknowledgement'); };
  await f.watcher.bind(sessionId);
  await f.watcher.park(options);
  await f.recover();
  await f.watcher.dispose();
  assert.equal((await f.mount().snapshot()).state, 'paused');
  await f.tick(600000);
  assert.equal(attempts, 1);
});

test('adapter and marked loop request: one selected turn parks, others do not wait or read session data', async t => {
  const f = fixture(t);
  let raw = { type: 'oauth', accountId: 'A', access: 'fake' };
  const accounts = createAccounts({ read: async () => raw, async modify(_, update) { raw = await update(raw) ?? raw; return raw; } });
  const pool = createPool(accounts, async () => ({ available: true }));
  t.after(() => pool.dispose());
  const events = [{ seq: 0, type: 'step/start', data: { turn: 1 } }];
  const delivered = [];
  const agent = {
    id: sessionId, model: { current: () => ({ model, provider }) }, status: 'running', inbox: { nextStep: [], nextTurn: [] },
    session: { id: sessionId, header: { createdAt: start }, get seq() { return events.length; }, inheritedEventCount: 0,
      requestHeader: () => ({ config: { provider, model } }), readEvents: async () => events },
    steer: message => delivered.push(message)
  };
  const inspected = [];
  const agents = { get(id) { inspected.push(id); return agent; }, withoutInitiator: fn => fn(), turnBoundaryOf: () => ({ lastTurn: 1, lastStepStartSeq: 0, openTurnStartSeq: 0 }) };
  let streamEvent, ready;
  const ctx = {
    inject(_, fn) { ready = fn(this); }, get: name => name === 'agents' ? agents : undefined,
    effect: fn => t.after(fn()), on(_, handler) { streamEvent = handler; },
    storageDomain: { async open(spec) { assert.equal(spec, watchDomain); return { global: f.global, close() {} }; } }
  };
  const watcher = installWatcher(ctx, pool);
  await ready;
  await watcher.bind(sessionId);
  const adapter = installAccountRouting({ async *stream() {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'usage_limit_reached' } } };
  } }, pool, watcher);
  async function send(id, marked) {
    const request = { ...options, sessionId: id, signal: new AbortController().signal };
    if (marked) markAgentLoopRequest(request);
    const chunks = await Array.fromAsync(streamEvent(request, () => adapter.stream({ ...request })));
    return chunks.at(-1).reason.failure.code;
  }
  assert.equal(await send('foreign', true), 'CODEX_QUOTA_EXHAUSTED');
  assert.equal(await send(sessionId, false), 'CODEX_QUOTA_EXHAUSTED');
  assert.equal(f.global.get().state, 'watching');
  assert.equal(await send(sessionId, true), 'CODEX_QUOTA_PAUSED');
  assert.ok(inspected.every(id => id === sessionId));
  events.push({ type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'CODEX_QUOTA_PAUSED' } } } });
  agent.status = 'idle';
  await f.tick(60000);
  await f.tick(5000);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].source.kind, 'plugin:dsh-codex-adapter');
});
