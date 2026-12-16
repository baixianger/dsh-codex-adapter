/** Pin each model attempt to one Codex account, including lazy credential reads. */
import { createHash } from "node:crypto";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

// Keep native response IDs and encrypted thinking on the issuing account only.
// PiAiAdapter converts history without replayState to provider-neutral messages.
function scopedOptions(options, tag) {
  return {
    ...options,
    ...(options.sessionId === undefined ? {} : { sessionId: digest(`${tag}:${options.sessionId}`) }),
    messages: options.messages.map(message => {
      const state = message.source?.replayState;
      if (state?.response?.kind !== "pi-ai" || state.response.provider !== options.provider || state.response.codexAccount === tag) return message;
      const { replayState, ...source } = message.source;
      return { ...message, source };
    })
  };
}

async function quota(pool, id, failure, signal) {
  if (!failure || signal?.aborted || (failure.status != null && failure.status !== 429)) return;
  const text = String(failure.message ?? "");
  const explicit = /\b(?:usage_limit_reached|subscription_sharing_usage_limit_exceeded)\b/i.test(`${failure.code} ${text}`);
  const friendly = /\bYou have hit your ChatGPT usage limit\b/i.test(text);
  const reached = /\bThe usage limit has been reached\b/i.test(text);
  const minutes = friendly && /Try again in ~(\d+) min\b/i.exec(text);
  if (minutes && Number.isSafeInteger(Number(minutes[1]) * 60_000)) {
    return { resetAt: Date.now() + Math.max(1, Number(minutes[1])) * 60_000 };
  }
  if (explicit) {
    const seconds = Number(/"resets_at"\s*:\s*(\d+)/.exec(text)?.[1]);
    const delay = failure.providerRetryAfterMs;
    return { resetAt: Number.isSafeInteger(seconds * 1000) ? seconds * 1000 :
      Number.isFinite(delay) && delay > 0 ? Date.now() + delay : undefined };
  }
  // pi-ai uses the same friendly text for unrelated HTTP 429s. A temporary
  // throttle must not park a subscription or replay the call on another one.
  if (friendly || reached || /\b(?:hit|reached) your (?:ChatGPT )?usage limit\b/i.test(text)) {
    try {
      const resetAt = await pool.confirmExhausted(id, signal);
      if (Number.isFinite(resetAt) && resetAt > Date.now()) return { resetAt };
    } catch {
      // An unavailable usage endpoint is not evidence of exhaustion.
      signal?.throwIfAborted();
    }
  }
}

async function* routed(pool, stream, options, watcher) {
  const { signal } = options;
  while (true) {
    // Outside PiAiAdapter's stream idle watchdog, including after a retry.
    const id = await pool.acquire(signal, { wait: !watcher });
    signal?.throwIfAborted();
    if (id === null) {
      const parked = await watcher.park(options);
      signal?.throwIfAborted();
      const code = parked ? "CODEX_QUOTA_PAUSED" : "CODEX_QUOTA_EXHAUSTED";
      const message = parked ? "Codex quota exhausted. This session will resume after quota recovery." : "Codex quota exhausted. Resume manually after reset.";
      yield { type: "finish", reason: { kind: "error", failure: { code, message: `${code}: ${message}` } } };
      return;
    }
    if (id === undefined) return yield* stream(options);
    const tag = digest(id);
    const run = fn => pool.run(id, fn);
    const iterator = run(() => stream(scopedOptions(options, tag))[Symbol.asyncIterator]());
    let emitted = false;
    let usage;
    let done = false;
    try {
      while (true) {
        let step;
        let thrown;
        try {
          step = await run(() => iterator.next());
        } catch (error) {
          thrown = error;
          if (!error) throw error;
        }
        if (step?.done) {
          done = true;
          if (usage) yield usage;
          return;
        }
        const chunk = step?.value;
        // pi-ai sends usage even before a zero-output error finish. Do not
        // forward this bookkeeping twice or mistake it for assistant output.
        if (!emitted && !usage && chunk?.type === "usage" && !chunk.usage.outputTokens) {
          usage = chunk;
          continue;
        }
        const failure = thrown ?? (chunk?.type === "finish" && chunk.reason.kind === "error" ? chunk.reason.failure : undefined);
        const limit = failure && await quota(pool, id, failure, signal);
        if (limit) {
          await pool.exhaust(id, limit.resetAt);
          if (!emitted && !signal?.aborted) break;
        }
        if (usage) {
          yield usage;
          usage = undefined;
        }
        if (thrown) throw thrown;
        emitted = true;
        const state = chunk.replayState;
        yield chunk.type === "finish" && state?.response?.kind === "pi-ai"
          ? { ...chunk, replayState: { ...state, response: { ...state.response, codexAccount: tag } } }
          : chunk;
      }
    } finally {
      if (!done) await run(() => iterator.return?.());
    }
  }
}

/** Wrap both public call paths; prepared calls retain their original model snapshot. */
export function installAccountRouting(adapter, pool, watcher) {
  const stream = adapter.stream.bind(adapter);
  const prepareCall = adapter.prepareCall?.bind(adapter);
  adapter.stream = options => routed(pool, stream, options, watcher);
  if (!prepareCall) return adapter;
  adapter.prepareCall = async (...args) => {
    const call = await prepareCall(...args);
    return { ...call, stream: options => routed(pool, call.stream.bind(call), options, watcher) };
  };
  return adapter;
}
