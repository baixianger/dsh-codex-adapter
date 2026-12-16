import { createHash } from "node:crypto";
import { createUserMessage } from "@deepseek-ai/dsh-llm";

const PROVIDER = "openai-codex";
const PAUSED = "CODEX_QUOTA_PAUSED";

function recoverable(reason) {
  if (reason?.kind === "interrupted") return true;
  if (reason?.kind === "aborted") return reason.reason?.kind === "disposed";
  return reason?.kind === "error" && (reason.error?.code === PAUSED ||
    (typeof reason.error?.message === "string" && reason.error.message.includes(`${PAUSED}:`)));
}

// Anchor to the exact step, not the log length. The driver writes an attempt,
// step/end and turn/end *after* the adapter records the wait. Crash repair also
// appends closers. None of those should invalidate an otherwise valid wait.
function describe(agent, boundary, events) {
  const { session, inbox } = agent;
  const { provider = "", model = "" } = agent.model.current() ?? {};
  const idle = agent.status === "idle";
  const turn = boundary.lastTurn;
  const start = events[0];
  const end = events.findLast(event => event.type === "turn/end");
  const request = session.requestHeader()?.config;
  const validStep = start?.type === "step/start" && start.data.turn === turn &&
    start.seq === boundary.lastStepStartSeq && request?.provider === provider && request.model === model;
  // An intervening prompt, queue edit (even insert followed by cancellation),
  // or explicit model selection invalidates the previously issued marker.
  const change = events.findLast(event => event.type === "user/message" ||
    event.type === "agent/inbox/spliced" || event.type === "model/selection");
  const marker = validStep ? createHash("sha256").update(JSON.stringify([
    session.id, session.header.createdAt, provider, model, turn, start.seq, start.time, change?.seq
  ])).digest("hex") : "";
  const stopped = !validStep || provider !== PROVIDER || !model ||
    inbox.nextTurn.length > 0 || inbox.nextStep.length > 0 ||
    events.some(event => ["assistant/message", "tool/call", "tool/result"].includes(event.type)) ||
    (end ? end.data.turn !== turn || !recoverable(end.data.reason) : idle || boundary.openTurnStartSeq == null);
  return { provider, model, idle, marker, stopped, turn };
}

/** Host-only bridge. Never search by title, enumerate agents or create a session. */
export function createWatchHost(ctx) {
  async function visit(sessionId, load, operation) {
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId !== sessionId.trim()) return;
    const agents = ctx.get("agents");
    if (!agents) return;
    return agents.withoutInitiator(async () => {
      let agent = agents.get(sessionId);
      if (!agent && load) {
        const result = await ctx.get("sessionController")?.resolveAgent(sessionId);
        if (result?.error && result.error.code !== "session/not-found") throw result.error;
        agent = result?.agent;
      }
      if (!agent || agent.id !== sessionId || agent.session.id !== sessionId) return;
      const { session } = agent;
      if (session.header.origin === "subagent" || session.header.origin === "side") return;
      const seq = session.seq;
      const boundary = agents.turnBoundaryOf(session);
      const from = boundary.lastStepStartSeq;
      const events = from == null || from < session.inheritedEventCount ? [] : await session.readEvents(from, seq);
      // No await between validating the observation and delivering the message.
      if (agents.get(sessionId) !== agent || session.seq !== seq) return;
      return operation(agent, describe(agent, boundary, events));
    });
  }
  return {
    currentSessionId() { return ctx.get("agents")?.currentInitiator()?.session.id; },
    /**
     * Offer only ordinary, existing sessions whose recorded next/last model is
     * Codex. This is a read-only menu; it neither loads nor watches them.
     */
    async listSessions(signal) {
      const controller = ctx.get("sessionController");
      if (!controller || typeof controller.list !== "function") return [];
      const listed = await controller.list({}, signal);
      const items = Array.isArray(listed?.items) ? listed.items : [];
      const choices = [];
      for (const item of items) {
        signal?.throwIfAborted();
        if (!item || typeof item.sessionId !== "string" || item.blank ||
            item.origin === "subagent" || item.origin === "side" ||
            item.formatStatus === "migration-required") continue;
        const values = item.projections?.values;
        const selection = values?.modelSelection?.next ?? values?.modelSelection?.lastUsed;
        if (selection?.provider !== PROVIDER || typeof selection.model !== "string" || !selection.model) continue;
        const title = typeof values?.title === "string" && values.title.trim() ? values.title.trim() : null;
        choices.push({ id: item.sessionId, title, model: selection.model, running: item.running === true });
      }
      return choices;
    },
    inspect(sessionId, { load = false } = {}) {
      return visit(sessionId, load, (_, state) => state);
    },
    async steer(sessionId, marker, text, guard = () => true) {
      if (!marker || typeof text !== "string" || !text.trim()) return false;
      return await visit(sessionId, true, async (agent, state) => {
        if (state.stopped || !state.idle || state.marker !== marker || guard() !== true) return false;
        agent.steer(createUserMessage({
          source: { kind: "plugin:dsh-codex-adapter", marker },
          content: [{ type: "text", text }]
        }));
        // The driver has already been woken. A failed flush must not be
        // mistaken for a rejected delivery and retried on the same turn.
        try { await ctx.get("sessions")?.flush(agent.session); }
        catch { ctx.logger?.warn?.("Codex continuation accepted but session flush failed"); }
        return true;
      }) ?? false;
    }
  };
}
