/** Account-scoped, secret-free Codex usage snapshots for the settings page. */
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const PROVIDER = "openai-codex";
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const percent = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

/** Unknown and missing windows remain unknown; never invent a zero balance. */
export function parseUsage(value) {
  if (!record(value)) throw new Error("Invalid usage response");
  const rateLimits = [];
  const add = (id, name, limit) => {
    if (!record(limit)) return;
    const windows = [];
    for (const item of [limit.primary_window, limit.secondary_window]) {
      if (!record(item) || !percent(item.used_percent) || !Number.isSafeInteger(item.limit_window_seconds) || item.limit_window_seconds <= 0) continue;
      const reset = item.reset_at;
      windows.push({
        remainingPercent: 100 - item.used_percent,
        windowSeconds: item.limit_window_seconds,
        ...(typeof reset === "number" && reset > 0 && Number.isFinite(new Date(reset * 1000).getTime()) ? { resetAt: reset * 1000 } : {})
      });
    }
    if (windows.length) rateLimits.push({ id, name, windows });
  };
  add("codex", "Codex", value.rate_limit);
  for (const item of Array.isArray(value.additional_rate_limits) ? value.additional_rate_limits : []) {
    if (record(item) && typeof item.metered_feature === "string") add(item.metered_feature.slice(0, 100), typeof item.limit_name === "string" ? item.limit_name.slice(0, 100) : item.metered_feature.slice(0, 100), item.rate_limit);
  }
  const credits = value.credits;
  const balance = record(credits) && typeof credits.balance === "string" && /^\d+(?:\.\d+)?$/.test(credits.balance) && credits.balance.length <= 64 ? credits.balance : undefined;
  return {
    ...(typeof value.plan_type === "string" && value.plan_type.length <= 80 ? { plan: value.plan_type } : {}),
    rateLimits,
    ...(record(credits) && credits.has_credits === true && typeof credits.unlimited === "boolean" ? { credits: { unlimited: credits.unlimited, ...(balance === undefined ? {} : { balance }) } } : {})
  };
}

// Re-check only the base Codex windows. Feature-specific limits and ordinary
// HTTP throttling must not take an entire account out of service.
export async function probeQuota(store, models, signal, requestFetch = globalThis.fetch) {
  const resolved = await models.getAuth(PROVIDER, { signal });
  const credential = await store.read(PROVIDER);
  const access = resolved?.auth.apiKey;
  if (!access || !credential?.accountId || credential.access !== access) return;
  const response = await requestFetch(USAGE_URL, {
    headers: { authorization: `Bearer ${access}`, "chatgpt-account-id": credential.accountId, accept: "application/json" },
    redirect: "error", signal
  });
  if (!response.ok) return;
  const raw = await response.json();
  const windows = parseUsage(raw).rateLimits.find(limit => limit.id === "codex")?.windows ?? [];
  const full = windows.filter(w => w.remainingPercent === 0);
  if (raw.rate_limit?.allowed === true && !raw.rate_limit.limit_reached) return { available: true };
  if (full.length || raw.rate_limit?.limit_reached === true) {
    return { available: false, resetAt: Math.max(0, ...full.map(w => w.resetAt ?? 0)) };
  }
  if (windows.length && raw.rate_limit?.allowed !== false) return { available: true };
}

/** Completion-based cache: account status never waits on a remote usage call. */
export function createUsageService({ store, models, requestFetch = globalThis.fetch, now = Date.now, ttlMs = 60_000, timeoutMs = 12_000 }) {
  let cached;
  let flight;
  let generation = 0;
  let disposed = false;
  const keyFor = (credential) => credential?.type === "oauth" ? JSON.stringify([credential.accountId, credential.refresh]) : undefined;
  const invalidate = () => {
    generation++;
    flight?.controller.abort();
    flight = undefined;
    cached = undefined;
  };
  const start = (key) => {
    const epoch = generation;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
    const job = { key, controller };
    flight = job;
    void (async () => {
      let result;
      let nextKey = key;
      try {
        const resolved = await models.getAuth(PROVIDER, { signal });
        const credential = await store.read(PROVIDER);
        const access = resolved?.auth.apiKey;
        if (!access || !credential?.accountId) throw new Error("Account unavailable");
        nextKey = keyFor(credential);
        if (disposed || epoch !== generation || controller.signal.aborted) return;
        job.key = nextKey;
        const response = await requestFetch(USAGE_URL, {
          headers: { authorization: `Bearer ${access}`, "chatgpt-account-id": credential.accountId, accept: "application/json" },
          redirect: "error", signal
        });
        if (!response.ok) {
          result = { state: response.status === 401 || response.status === 403 ? "reauth" : "unavailable" };
        } else {
          result = { state: "ready", ...parseUsage(await response.json()), updatedAt: now() };
        }
      } catch {
        // Transport errors can contain headers or response bodies. Only a
        // stable state crosses the route; the browser supplies localized copy.
        result = { state: "unavailable" };
      }
      if (disposed || epoch !== generation || controller.signal.aborted) return;
      const current = await store.read(PROVIDER).catch(() => undefined);
      if (keyFor(current) !== nextKey) return;
      const previous = cached?.key === key || cached?.key === nextKey ? cached.value : undefined;
      cached = { key: nextKey, until: now() + (result.state === "ready" ? ttlMs : 15_000), value: {
        ...(result.state !== "ready" && previous?.updatedAt ? { ...previous, stale: true } : {}), ...result
      } };
    })().catch(() => {}).finally(() => { if (flight === job) flight = undefined; });
  };
  return {
    async snapshot({ force = false } = {}) {
      if (disposed) return { state: "unavailable" };
      const credential = await store.read(PROVIDER);
      const key = keyFor(credential);
      if (key === undefined) { invalidate(); return { state: "signed-out" }; }
      if ((cached && cached.key !== key) || (flight && flight.key !== key)) invalidate();
      if (!flight && (force || !cached || cached.until <= now())) start(key);
      return cached ? { ...cached.value, refreshing: !!flight } : { state: "loading" };
    },
    invalidate,
    dispose() { disposed = true; invalidate(); }
  };
}
