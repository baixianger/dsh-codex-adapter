import { z } from "zod";
import * as llm from "@deepseek-ai/dsh-llm";
import { createWatchHost } from "./watch-host.js";

const CODEX = "openai-codex";
const RESUME = "Codex 订阅额度已恢复。请检查上次中断的工作和工具执行结果，只继续尚未完成的任务。不要重复已完成的操作，不要扩大原有授权范围。";
const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/);
const binding = z.object({ sessionId: idSchema }).strict();
const schema = z.union([
  z.object({ state: z.literal("off") }).strict(),
  binding.extend({ state: z.enum(["watching", "paused"]) }),
  binding.extend({ state: z.literal("waiting"), marker: z.string().min(1), resetAt: z.number().int().positive(), eligible: z.array(z.string()).min(1) })
]);
// One fixed slot, never a table of sessions. No prompts, transcripts or tokens.
export const watchDomain = {
  name: "codex_session_watch", version: 1, tables: {},
  global: { schema, initial: { state: "off" } }
};

function reject(code) { throw Object.assign(new Error(code), { code }); }

export function createWatcher(global, host, pool) {
  let value = schema.parse(global.get());
  let tail = Promise.resolve();
  let timer;
  let cancelled = false;
  const lifetime = new AbortController();
  const valid = () => !cancelled && !lifetime.signal.aborted;
  function serial(fn) {
    const task = tail.then(fn);
    tail = task.catch(() => {});
    return task;
  }
  function arm() {
    clearTimeout(timer);
    if (!valid() || value.state !== "waiting") return;
    const delay = Math.min(2147483647, Math.max(1000, value.resetAt - Date.now()));
    timer = setTimeout(() => {
      void serial(recover).catch(() => {
        if (valid() && value.state === "waiting") timer = setTimeout(arm, 60000).unref();
      });
    }, delay).unref();
  }
  async function save(next) {
    const parsed = schema.parse(next);
    await global.set(parsed);
    value = parsed;
    arm();
  }
  async function recover() {
    if (!valid() || value.state !== "waiting") return;
    const { sessionId, marker, eligible, resetAt } = value;
    if (Date.now() < resetAt) return arm();
    const capacity = await pool.capacity();
    if (!capacity.active) {
      if (!capacity.eligible.some(id => eligible.includes(id))) return save({ sessionId, state: "paused" });
      // Allow the pool's timer to finish its own quota refresh first.
      return save({ ...value, resetAt: Math.max(Date.now() + 5000, capacity.resetAt ?? 0) });
    }
    if (!eligible.includes(capacity.active)) return save({ sessionId, state: "paused" });
    if (!await pool.verify(capacity.active, lifetime.signal)) {
      const next = await pool.capacity();
      return save({ ...value, resetAt: Math.max(Date.now() + 60000, next.resetAt ?? 0) });
    }
    if (!valid()) return;
    const current = await host.inspect(sessionId, { load: true });
    if (!current || current.provider !== CODEX) return save({ sessionId, state: "paused" });
    if (current.marker !== marker || current.stopped || !current.idle) {
      // A newer turn, manual stop, pending input, or native restart recovery wins.
      return save({ sessionId, state: "watching" });
    }
    if ((await pool.capacity()).active !== capacity.active) return save({ sessionId, state: "paused" });
    // Durable claim BEFORE dispatch: on an ambiguous crash prefer missing one
    // wake-up to duplicating a user task. A stale claim requires re-binding.
    await save({ sessionId, state: "paused" });
    if (valid() && await host.steer(sessionId, marker, RESUME, valid)) await save({ sessionId, state: "watching" });
  }
  arm();
  return {
    matches: id => valid() && value.sessionId === id && (value.state === "watching" || value.state === "waiting"),
    async snapshot() {
      const { state, sessionId, resetAt } = value;
      return { available: true, state, ...(sessionId ? { sessionId } : {}), ...(resetAt ? { resetAt } : {}) };
    },
    sessions(signal) { return host.listSessions(signal); },
    bind(sessionId) {
      return serial(async () => {
        if (value.state !== "off") reject("already-bound");
        if (!idSchema.safeParse(sessionId).success) reject("not-found");
        const info = await host.inspect(sessionId, { load: true });
        if (!info) reject("not-found");
        if (info.provider !== CODEX || !info.model) reject("not-codex");
        await save({ sessionId, state: "watching" });
      });
    },
    unbind(sessionId) {
      if (!sessionId || sessionId !== value.sessionId) reject("not-found");
      cancelled = true;
      return serial(async () => {
        try { await save({ state: "off" }); } finally { cancelled = false; }
      });
    },
    park({ sessionId, provider, model, signal }) {
      if (!this.matches(sessionId) || provider !== CODEX) return false;
      return serial(async () => {
        if (!this.matches(sessionId) || signal?.aborted) return false;
        const info = await host.inspect(sessionId);
        if (!info || info.provider !== CODEX || info.model !== model || info.idle || !info.marker) return false;
        const { active, eligible, resetAt } = await pool.capacity();
        if (active || !eligible.length || !resetAt || signal?.aborted || !valid()) return false;
        await save({ state: "waiting", sessionId, marker: info.marker, eligible, resetAt });
        return true;
      });
    },
    dispose() {
      lifetime.abort();
      clearTimeout(timer);
      return tail;
    }
  };
}

/** No session enumeration or event-log subscription. A loop's original object
 * is marked before DSH projects files/tools and potentially copies the request. */
export function installWatcher(ctx, pool) {
  let watcher;
  const requests = new WeakMap();
  ctx.inject(["storageDomain", "agents", "sessionController"], async child => {
    if (!child.storageDomain || !llm.isAgentLoopRequest) return;
    const domain = await child.storageDomain.open(watchDomain);
    const owned = createWatcher(domain.global, createWatchHost(child), pool);
    watcher = owned;
    child.effect(() => async () => {
      if (watcher === owned) watcher = undefined;
      await owned.dispose();
      await domain.close();
    }, "dsh-codex-adapter: selected session");
    child.on("llm/stream", (request, next) => {
      if (owned.matches(request.sessionId) && request.provider === CODEX && request.signal && llm.isAgentLoopRequest(request)) {
        requests.set(request.signal, { owner: owned, id: request.sessionId, model: request.model });
      }
      return next();
    });
  });
  return {
    snapshot: async () => watcher?.snapshot() ?? { available: false, state: "off" },
    sessions: async signal => watcher ? watcher.sessions(signal) : reject("unavailable"),
    bind: async id => watcher ? watcher.bind(id) : reject("unavailable"),
    unbind: async id => watcher ? watcher.unbind(id) : reject("unavailable"),
    park(request) {
      const ticket = requests.get(request.signal);
      if (!ticket || ticket.owner !== watcher || ticket.id !== request.sessionId || ticket.model !== request.model) return false;
      requests.delete(request.signal);
      return watcher.park(request);
    }
  };
}
