import { AsyncLocalStorage } from "node:async_hooks";

const RETRY = 60_000;
// A backup serving does not mean a cooled higher-priority account must wait
// for its saved deadline: re-check usage without making a model request.
const RECHECK = 60_000;
const MODES = ["priority", "sticky", "manual"];

function select({ order, mode, cooldowns, activeId }) {
  if (mode === "manual") return cooldowns[order[0]] ? undefined : order[0];
  if (mode === "sticky" && order.includes(activeId) && !cooldowns[activeId]) return activeId;
  return order.find(id => !cooldowns[id]);
}
function shouldRecheck(s) {
  return s.mode === "priority" && s.order.length > 1 && s.cooldowns[s.order[0]] &&
    s.order.slice(1).some(id => !s.cooldowns[id]);
}
function nextCheck(s, now) {
  const reset = Math.min(...Object.values(s.cooldowns));
  return shouldRecheck(s) ? Math.min(reset, now + RECHECK) : reset;
}

/** Persist quota deadlines, not requests. A pending turn stays owned by DSH. */
export function createPool(accounts, probe, now = Date.now) {
  const context = new AsyncLocalStorage();
  const lifetime = new AbortController();
  const waiters = new Set();
  const checking = new Map();
  let timer;
  let revision = 0;
  const run = (id, fn) => context.run(id, fn);
  const deadline = at => Number.isSafeInteger(at) && at > now() ? at : now() + RETRY;
  const check = async (id, signal) => {
    const signals = [lifetime.signal, AbortSignal.timeout(12_000)];
    if (signal) signals.push(signal);
    try { return await run(id, () => probe(id, AbortSignal.any(signals))); }
    catch { signal?.throwIfAborted(); lifetime.signal.throwIfAborted(); }
  };
  function arm(next, version) {
    if (version !== revision || lifetime.signal.aborted) return;
    clearTimeout(timer);
    timer = undefined;
    if (!Number.isFinite(next)) return;
    timer = setTimeout(() => {
      void recover().then(schedule).catch(() => arm(now() + RETRY, version));
    }, Math.min(2_147_483_647, Math.max(0, next - now()))).unref();
  }
  async function schedule() {
    const version = ++revision;
    try {
      const settings = await accounts.readSettings();
      arm(nextCheck(settings, now()), version);
    } catch (error) {
      arm(now() + RETRY, version);
      throw error;
    } finally {
      for (const wake of waiters) wake();
    }
  }
  function record(id, at, result) {
    return accounts.updateSettings(s => {
      if (s.cooldowns[id] !== at) return s; // removed, signed in again or exhausted later
      const cooldowns = { ...s.cooldowns };
      // While a backup is serving, only switch back on positive evidence.
      // With no alternative, permit a real request to test an unknown reset.
      if (result?.available || (!result && !select(s))) delete cooldowns[id];
      else cooldowns[id] = deadline(result?.resetAt);
      return { ...s, cooldowns };
    });
  }
  function checkCooldown(id, at) {
    if (checking.has(id)) return checking.get(id);
    const task = check(id).then(result => record(id, at, result)).finally(() => checking.delete(id));
    checking.set(id, task);
    return task;
  }
  async function recover() {
    const settings = await accounts.readSettings();
    const early = shouldRecheck(settings) ? settings.order[0] : undefined;
    await Promise.all(Object.entries(settings.cooldowns).map(([id, at]) => {
      if (at > now() && id !== early) return;
      return checkCooldown(id, at);
    }));
  }
  async function refreshCooldown(id) {
    const at = (await accounts.readSettings()).cooldowns[id];
    if (at === undefined) return true;
    await checkCooldown(id, at);
    await schedule();
    return (await accounts.readSettings()).cooldowns[id] === undefined;
  }
  async function change(fn) {
    await accounts.updateSettings(fn);
    await schedule();
  }
  async function current() {
    const s = await accounts.readSettings();
    return select(s) ?? s.order[0];
  }
  async function acquire(signal, { wait = true } = {}) {
    for (;;) {
      lifetime.signal.throwIfAborted();
      signal?.throwIfAborted();
      const version = revision;
      const s = await accounts.readSettings();
      if (version !== revision) continue;
      if (!s.order.length) return undefined;
      lifetime.signal.throwIfAborted();
      // Only the timer performs probes. Cancelling a waiting session needn't
      // wait for a network request shared with every other session.
      if (!timer) arm(nextCheck(s, now()), version);
      const id = select(s);
      if (id) {
        if (s.mode === "sticky" && id !== s.activeId) {
          await change(latest => latest.mode === "sticky" ? { ...latest, activeId: select(latest) } : latest);
          continue;
        }
        signal?.throwIfAborted();
        return id;
      }
      // The Web adapter ends the turn instead of keeping an unselected
      // session or a suspended request alive for an entire quota window.
      if (!wait) return null;
      // Registration is synchronous with the revision check: no lost wakeup
      // if another session signs in or changes priority while we are waiting.
      await new Promise(resolve => {
        const wake = () => {
          waiters.delete(wake);
          signal?.removeEventListener("abort", wake);
          resolve();
        };
        waiters.add(wake);
        signal?.addEventListener("abort", wake, { once: true });
        if (signal?.aborted || lifetime.signal.aborted || revision !== version) wake();
      });
    }
  }
  const store = Object.fromEntries(["read", "list", "modify", "delete"].map(method => [method, async (...args) => {
    const id = context.getStore() ?? await current();
    return accounts.forAccount(id)[method](...args);
  }]));
  return {
    store, run, acquire, current, schedule,
    async capacity() {
      const s = await accounts.readSettings();
      const eligible = s.mode === "manual" ? s.order.slice(0, 1) : s.order;
      const resetAt = Math.min(...eligible.map(id => s.cooldowns[id] ?? Infinity));
      return { eligible, active: select(s), resetAt: Number.isFinite(resetAt) ? resetAt : undefined };
    },
    async verify(id, signal) {
      const result = await check(id, signal);
      if (result?.available === false) await this.exhaust(id, result.resetAt);
      return result?.available === true;
    },
    async confirmExhausted(id, signal) {
      const result = await check(id, signal);
      if (result?.available === false) return deadline(result.resetAt);
    },
    async exhaust(id, at) {
      if (!id) return;
      await change(s => s.order.includes(id) ? { ...s, cooldowns: {
        ...s.cooldowns, [id]: Math.max(s.cooldowns[id] ?? 0, deadline(at))
      } } : s);
    },
    async snapshot() {
      const { settings: s, rows: roster } = await accounts.roster();
      const rows = new Map(roster.map(row => [row.id, row]));
      return { mode: s.mode, accounts: s.order.filter(id => rows.has(id)).map(id => ({
        id, label: rows.get(id).label, primary: id === s.order[0], active: id === select(s),
        ...(s.cooldowns[id] ? { resetAt: s.cooldowns[id] } : {})
      })) };
    },
    async prefer(id) {
      await change(s => {
        if (!s.order.includes(id)) throw new Error("Unknown account");
        return { ...s, order: [id, ...s.order.filter(other => other !== id)], activeId: id };
      });
      await refreshCooldown(id);
      return await current() === id;
    },
    setMode: mode => change(s => {
      if (!MODES.includes(mode)) throw new Error("Unknown account mode");
      return { ...s, mode, activeId: select(s) ?? s.order[0] };
    }),
    async remove(id) { await accounts.remove(id); await schedule(); },
    dispose() {
      lifetime.abort();
      clearTimeout(timer);
      for (const wake of waiters) wake();
    }
  };
}
