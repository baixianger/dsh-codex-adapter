/**
 * Host-side surfaces for the Codex route: the plugin-owned settings section, the
 * authorization flow the harness can render, and the HTTP route the settings
 * card calls.
 *
 * The card's transport is a Connection **Fetch route under `/api`**, which is
 * the mechanism the shipped plugins use (`/api/file`,
 * `/api/session/uploadFileBinary`, …) and the one this deployment actually
 * serves: Connection mounts a single `/api` prefix route carrying the browser
 * fence, and dispatches its exact Fetch routes from there. A per-plugin
 * `connection.rpc.handle("/<channel>")` registration produces no reachable
 * route at all here.
 *
 * Credential material never crosses the settings route: `status` reports
 * metadata, and `import` answers with the account label only.
 * @module dsh-codex-adapter/surface
 */
import { recordKeyFor } from "./credentials.js";

/** Settings namespace whose section this package owns. */
export const SETTINGS_NAMESPACE = "dsh-codex-adapter";

/** HTTP path the settings card posts to; under `/api` so Connection fences it. */
export const SETTINGS_PATH = `/api/${SETTINGS_NAMESPACE}`;

/** Bounded notice history one login attempt keeps for its surface. */
const MAX_NOTICES = 50;
const LOGIN_TIMEOUT_MS = 10 * 60_000;

/**
 * One login attempt's state machine.
 *
 * pi-ai's flow reports notices and asks questions; a surface that renders in a
 * browser cannot answer a promise, so the attempt parks each pending prompt
 * here until `answer` or `cancel` arrives.
 * @param options - how to start one attempt.
 * @returns the controller a settings surface drives.
 */
export function createLoginController(options) {
  let attempt;
  let revision = 0;
  const timeoutMs = options.timeoutMs ?? LOGIN_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("login timeout must be a positive integer");

  const finish = (state, phase, error) => {
    if (state.phase !== "running") return;
    state.phase = phase;
    state.error = error === undefined ? undefined : String(error.message ?? error);
    clearTimeout(state.timer);
    state.pending?.reject(error ?? new Error("dsh-codex-adapter: the sign-in finished"));
    state.pending = undefined;
  };

  const interactionFor = (state, signal) => ({
    // pi-ai's OAuth flow wires its own abort handling onto this signal, so an
    // interaction without one fails as soon as the browser flow starts.
    signal,
    notify(notice) {
      if (state.phase !== "running") return;
      state.notices.push(notice.type === undefined ? notice : translateNotice(notice));
      if (state.notices.length > MAX_NOTICES) state.notices.splice(0, state.notices.length - MAX_NOTICES);
    },
    prompt(prompt) {
      if (state.phase !== "running" || signal.aborted) return Promise.reject(signal.reason ?? new Error("the sign-in is no longer running"));
      return new Promise((resolve, reject) => {
        // pi-ai resolves one prompt by racing it against the local callback and
        // withdrawing the loser through this signal; honouring it keeps a
        // finished attempt from still reporting a question.
        const promptSignal = prompt.signal;
        const clear = () => {
          if (state.pending?.prompt === prompt) state.pending = undefined;
        };
        const onAbort = () => {
          clear();
          reject(promptSignal?.reason ?? new Error("dsh-codex-adapter: the sign-in question was withdrawn"));
        };
        if (promptSignal?.aborted === true) {
          onAbort();
          return;
        }
        promptSignal?.addEventListener("abort", onAbort, { once: true });
        state.pending = {
          prompt,
          resolve(value) {
            promptSignal?.removeEventListener("abort", onAbort);
            clear();
            resolve(value);
          },
          reject(error) {
            promptSignal?.removeEventListener("abort", onAbort);
            clear();
            reject(error);
          }
        };
      });
    }
  });

  return {
    /**
     * Start one attempt. A second call while one runs is refused rather than
     * racing two OAuth flows against one record.
     * @param method - the flow method id to run.
     * @returns the new attempt's state.
     */
    begin(method) {
      if (attempt?.phase === "running") throw new Error("dsh-codex-adapter: a sign-in is already running");
      const controller = new AbortController();
      const startedAt = Date.now();
      const state = { phase: "running", revision: ++revision, startedAt, expiresAt: startedAt + timeoutMs, notices: [], pending: undefined, error: undefined, controller };
      attempt = state;
      state.timer = setTimeout(() => {
        const error = new Error("Sign-in timed out. Start again.");
        finish(state, "failed", error);
        controller.abort(error);
        options.cancel?.();
      }, timeoutMs);
      state.timer.unref?.();
      Promise.resolve()
        .then(() => {
          controller.signal.throwIfAborted();
          return options.begin({ method, signal: controller.signal, interaction: interactionFor(state, controller.signal) });
        })
        .then(
          () => finish(state, "authorized"),
          (error) => finish(state, controller.signal.aborted ? "cancelled" : "failed", error)
        );
      return this.state();
    },

    /** @returns the current attempt, or an idle state. */
    state() {
      if (attempt === undefined) return { phase: "idle", notices: [], prompt: null, error: undefined };
      return {
        phase: attempt.phase,
        revision: attempt.revision,
        startedAt: attempt.startedAt,
        expiresAt: attempt.expiresAt,
        notices: attempt.notices.map((notice) => ({ ...notice })),
        // The wire shape, never pi-ai's raw prompt: that one carries an
        // AbortSignal plus provider-specific fields, and this answer has to
        // survive JSON.
        prompt: attempt.pending === undefined ? null : translatePrompt(attempt.pending.prompt),
        error: attempt.error
      };
    },

    /**
     * Answer the parked prompt.
     * @param value - what the human typed, or a chosen option id.
     * @returns the resulting state.
     */
    answer(value) {
      const pending = attempt?.pending;
      if (pending === undefined) throw new Error("dsh-codex-adapter: no sign-in question is waiting");
      attempt.pending = undefined;
      pending.resolve(value);
      return this.state();
    },

    /**
     * Withdraw the running attempt.
     * @returns the resulting state.
     */
    cancel() {
      if (attempt?.phase !== "running") return this.state();
      const error = new Error("dsh-codex-adapter: the sign-in was withdrawn");
      finish(attempt, "cancelled", error);
      // Abort the attempt itself, not only the seam that may be driving it:
      // without an authorization service the flow runs on this controller.
      attempt.controller.abort(error);
      options.cancel?.();
      return this.state();
    }
  };
}

function ok(value) {
  return { ok: true, value };
}

function failure(code, message) {
  return { ok: false, error: { code, message, details: {} } };
}

const watcherErrors = new Map([
  ["not-codex", "Select a Codex session."], ["not-idle", "Select an idle session."],
  ["not-found", "Session not found."], ["already-bound", "Another session is already bound."],
  ["unavailable", "Session monitoring is unavailable."]
]);

async function watcherStatus(watcher) {
  if (!watcher) return undefined;
  try {
    const { available, sessionId, state, resetAt } = await watcher.snapshot();
    if (["watching", "waiting", "paused", "off"].includes(state)) return {
      available: available === true, state,
      ...(state !== "off" && typeof sessionId === "string" ? { sessionId } : {}),
      ...(state === "waiting" && Number.isFinite(resetAt) ? { resetAt } : {})
    };
  } catch { /* Do not expose host/session details or break the account page. */ }
  return { available: false, state: "off" };
}

/**
 * Build the `/dsh-codex-adapter` channel handler.
 *
 * Every input is answered with an RpcResult: a thrown handler becomes a bare
 * HTTP 500 that the browser can only report as a transport failure.
 * @param options - the credential surface and the login controller.
 * @returns the channel handler.
 */
export function createSurfaceHandler(options) {
  const { auth, controller, pool, watcher } = options;
  let mutation;
  return async (endpoint, payload) => {
    const args = payload?.args;
    if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
      return failure("bad-request", `dsh-codex-adapter endpoint ${endpoint} requires an args object`);
    }
    const call = args ?? {};
    try {
      switch (endpoint) {
        case "status": {
          // One snapshot, and the pending state lives on the HOST. A card that
          // mounts again — or a page that reloads — while a sign-in is running
          // has to be able to see it, and the browser then needs to poll only
          // this one endpoint. Every peer implementation of this flow keeps the
          // in-flight flag host-side for exactly that reason; without it, the
          // interval is owned by component state that a remount throws away and
          // the card never converges.
          const before = controller.state();
          let status = await auth.status();
          const after = controller.state();
          if (before.revision !== after.revision || before.phase !== after.phase) status = await auth.status();
          const attempt = controller.state();
          const roster = await pool?.snapshot();
          return ok({
            ...status,
            watcher: await watcherStatus(watcher),
            pool: roster && {
              mode: roster.mode,
              accounts: roster.accounts.map(({ id, label, active, primary, resetAt, unavailable }) =>
                ({ id, label, active, primary, resetAt, unavailable }))
            },
            signingIn: attempt.phase === "running",
            operation: mutation ?? null,
            features: options.features?.read(),
            phase: attempt.phase,
            revision: attempt.revision,
            loginExpiresAt: attempt.expiresAt,
            usage: options.usage && status.authenticated ? await options.usage.snapshot({ force: call.force === true }) : undefined,
            notices: attempt.notices,
            prompt: attempt.prompt,
            attemptError: attempt.error
          });
        }
        case "watcher.sessions": {
          if (!watcher || typeof watcher.sessions !== "function") return failure("unavailable", watcherErrors.get("unavailable"));
          try {
            const listed = await watcher.sessions(AbortSignal.timeout(10000));
            const items = (Array.isArray(listed) ? listed : []).flatMap((item) => {
              if (typeof item?.id !== "string" || !item.id || item.id.length > 512 || typeof item.model !== "string" || !item.model) return [];
              return [{
                id: item.id,
                title: typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 200) : null,
                model: item.model.slice(0, 120),
                running: item.running === true
              }];
            });
            return ok({ items });
          } catch {
            return failure("unavailable", watcherErrors.get("unavailable"));
          }
        }
        case "watcher.bind":
        case "watcher.unbind": {
          if (!watcher) return failure("unavailable", watcherErrors.get("unavailable"));
          if (mutation || controller.state().phase === "running") return failure("busy", "Another operation is in progress.");
          const { sessionId } = call;
          if (typeof sessionId !== "string" || !sessionId || sessionId.length > 512 || /[\s\x00-\x1f\x7f]/u.test(sessionId)) {
            return failure("bad-request", "An exact session ID is required.");
          }
          mutation = endpoint;
          try {
            if (endpoint === "watcher.bind") await watcher.bind(sessionId);
            else await watcher.unbind(sessionId);
            return ok({ updated: true });
          } catch (error) {
            const code = watcherErrors.has(error?.code) ? error.code : "unavailable";
            return failure(code, watcherErrors.get(code));
          } finally { mutation = undefined; }
        }
        case "account.prefer":
        case "account.remove":
        case "account.mode": {
          if (!pool) return failure("unavailable", "Account switching is unavailable.");
          if (mutation || controller.state().phase === "running") return failure("busy", "A sign-in or account operation is already running.");
          if (endpoint === "account.mode" ? !["priority", "sticky", "manual"].includes(call.mode) : typeof call.id !== "string" || !call.id.trim()) {
            return failure("bad-request", "Invalid account or switching mode.");
          }
          mutation = endpoint;
          try {
            let active;
            if (endpoint === "account.mode") await pool.setMode(call.mode);
            else if (endpoint === "account.prefer") active = await pool.prefer(call.id);
            else await pool.remove(call.id);
            options.usage?.invalidate();
            return ok({ updated: true, ...(typeof active === "boolean" ? { active } : {}) });
          } finally { mutation = undefined; }
        }
        case "import": {
          if (mutation || controller.state().phase === "running") return failure("busy", "A sign-in or account operation is already running.");
          mutation = "import";
          try {
            const credential = await auth.importFrom(typeof call.path === "string" && call.path !== "" ? call.path : undefined);
            options.usage?.invalidate();
            return ok({ imported: true, account: credential.email ?? credential.accountId ?? null });
          } finally { mutation = undefined; }
        }
        case "logout": {
          if (mutation || controller.state().phase === "running") return failure("busy", "Cancel the current sign-in before changing accounts.");
          mutation = "logout";
          try {
            await auth.logout();
            options.usage?.invalidate();
            return ok({ authenticated: pool ? (await auth.status()).authenticated : false });
          } finally { mutation = undefined; }
        }
        case "login.begin":
          if (mutation) return failure("busy", "An account operation is already running.");
          return ok(controller.begin(typeof call.method === "string" && call.method !== "" ? call.method : "oauth"));
        case "login.state":
          return ok(controller.state());
        case "login.answer":
          return ok(controller.answer(String(call.value ?? "")));
        case "login.cancel":
          return ok(controller.cancel());
        case "preferences.update":
          if (!options.features) return failure("unavailable", "Settings are unavailable.");
          return ok(await options.features.update(call));
        default:
          return failure("bad-request", `unknown dsh-codex-adapter endpoint: ${endpoint}`);
      }
    } catch (error) {
      return failure("internal", error?.message ?? String(error));
    }
  };
}

/** The custom settings view edits the loader entry's volatile fields. */
export function installSettingsSection(ctx, options) {
  ctx.inject(["settings"], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
  ctx.on("loader/volatile-update", options.onResolved);
}

/**
 * Register this route's sign-in with the harness authorization seam, which is
 * how a provider-owned login reaches any authorization surface the deployment
 * mounts.
 * @param ctx - the plugin context.
 * @param options - flow identity and the run body.
 */
export function registerAuthorizationFlow(ctx, options) {
  ctx.inject(["authorization"], (authorizedCtx) => {
    const key = recordKeyFor(options.provider);
    if (authorizedCtx.authorization.describe?.(key)) return;
    authorizedCtx.authorization.registerFlow({
      key,
      label: options.label,
      methods: options.methods,
      run: options.run
    });
  });
}

/** JSON response carrying one RpcResult envelope. */
function envelopeResponse(result) {
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

/**
 * Answer one settings-card POST.
 *
 * Connection's `/api` route has already applied the browser fence, so this only
 * has to decode the envelope, dispatch the endpoint, and always answer 200 with
 * an RpcResult — a thrown handler would surface as an opaque transport failure.
 * @param handler - the channel handler.
 * @param request - the incoming request.
 * @returns the response carrying the RpcResult.
 */
export async function handleSettingsRequest(handler, request) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return envelopeResponse(failure("bad-request", "request body is not JSON"));
  }
  const endpoint = payload?.endpoint;
  if (typeof endpoint !== "string" || endpoint === "") {
    return envelopeResponse(failure("bad-request", "endpoint must be a non-empty string"));
  }
  return envelopeResponse(await handler(endpoint, payload));
}

/**
 * Publish the settings route on `/api`.
 *
 * `connection` is a hard dependency of this callback, not an ambient property:
 * reading `ctx.connection` without declaring it yields no service, so the route
 * would never be registered and every call from the card would fall through to
 * the web carrier's static fallback, which answers a non-GET request with 405.
 * @param ctx - the plugin context.
 * @param handler - the channel handler.
 */
export function registerSettingsChannel(ctx, handler) {
  ctx.inject(["connection"], (connectionCtx) => {
    connectionCtx.effect(() => connectionCtx.connection.fetch.register({
      path: SETTINGS_PATH,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: (request) => handleSettingsRequest(handler, request)
    }), "dsh-codex-adapter: settings route");
  });
}

/**
 * Translate one pi-ai login notice into the seam's notice shape.
 * @param event - the provider's notification.
 * @returns the harness-facing notice.
 */
export function translateNotice(event) {
  if (event.type === "auth_url") {
    return { message: event.instructions ?? "Open this page to continue signing in", url: event.url };
  }
  if (event.type === "device_code") {
    return { message: `Enter the code ${event.userCode} at ${event.verificationUri}`, url: event.verificationUri, code: event.userCode };
  }
  return { message: event.message };
}

/**
 * Translate one pi-ai login prompt into the seam's prompt shape.
 * @param prompt - the provider's question.
 * @returns the harness-facing prompt.
 */
export function translatePrompt(prompt) {
  const type = prompt.type ?? prompt.kind;
  const kind = type === "secret" ? "secret" : type === "select" ? "select" : "text";
  return {
    kind,
    message: prompt.message,
    ...prompt.placeholder === undefined ? {} : { placeholder: prompt.placeholder },
    ...prompt.options === undefined
      ? {}
      : { options: prompt.options.map((option) => ({ id: option.id, label: option.label, ...option.description === undefined ? {} : { description: option.description } })) }
  };
}

/** Public settings updates for the capability controls shown by this plugin. */
export function createFeatureSettings(getSettings, fallback, entryId = "llm-openai-codex-adapter") {
  const read = () => {
    const settings = getSettings();
    const descriptor = settings?.describe({ redactSecrets: true }).find((item) => item.ns === entryId);
    const value = descriptor?.value ?? fallback();
    return {
      writable: settings?.writable === true && !!descriptor,
      revision: descriptor?.revision,
      fastMode: value.fastMode === true,
      imagegen: { enabled: value.imagegen?.enabled ?? true, model: value.imagegen?.model },
      search: { enabled: value.search?.enabled ?? true, mode: value.search?.mode ?? "cached" }
    };
  };
  return {
    read,
    async update({ field, value, revision }) {
      const toggles = ["fastMode", "imagegen.enabled", "search.enabled"];
      if (!(toggles.includes(field) && typeof value === "boolean") && !(field === "search.mode" && ["cached", "indexed", "live"].includes(value))) throw new TypeError("Unsupported Codex setting");
      if (!Number.isSafeInteger(revision) || revision < 0) throw new TypeError("A settings revision is required");
      const settings = getSettings();
      if (!settings?.writable) throw new Error("Settings are read-only");
      const [section, property] = field.split(".");
      await settings.update(entryId, { [section]: property ? { [property]: value } : value }, revision);
      return read();
    }
  };
}
