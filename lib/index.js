/** OpenAI Codex model route, image generation and search for DeepSeek Harness. */
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import Schema from "@deepseek-ai/schemastery";
import { resolveImageAttachmentAccess } from "@deepseek-ai/dsh-llm";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { createSeamStore } from "./credentials.js";
import { withFastMode } from "./fast.js";
import { createCodexAuth } from "./auth.js";
import { createUsageService, probeQuota } from "./usage.js";
import { createAccounts } from "./accounts.js";
import { createPool } from "./pool.js";
import { installAccountRouting } from "./route.js";
import { installWatcher } from "./watcher.js";
import {
  SETTINGS_NAMESPACE,
  createFeatureSettings,
  createLoginController,
  createSurfaceHandler,
  installSettingsSection,
  registerAuthorizationFlow,
  registerSettingsChannel,
  translateNotice,
  translatePrompt
} from "./surface.js";
import { createModels } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import {
  IMAGEGEN_TOOL_NAME,
  OPENAI_CODEX_IMAGE_MODEL,
  createCodexImageClient,
  registerImagegenTool
} from "./images.js";
import {
  DEFAULT_SEARCH_CONTEXT_SIZE,
  DEFAULT_SEARCH_MAX_OUTPUT_TOKENS,
  DEFAULT_SEARCH_MODE,
  DEFAULT_SEARCH_MODEL,
  OPENAI_CODEX_SEARCH_PROVIDER,
  SEARCH_CONTEXT_SIZES,
  SEARCH_MODES,
  createCodexSearchProvider,
  registerCodexSearchProvider
} from "./search.js";

/** The LLM route this adapter serves. */
export const OPENAI_CODEX_PROVIDER = "openai-codex";

/** ChatGPT Codex backend base URL shared by the model route and the image endpoints. */
export const OPENAI_CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex";

/** Credential document filename below the harness home. */
export const AUTH_FILENAME = ".openai-codex-auth.json";

/** Credential document format version, shared with the Codex OAuth document on disk. */
export const AUTH_FORMAT_VERSION = 1;

const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;
const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 2_560_000;
const DEFAULT_REQUEST_IMAGE_BYTES = 1024 * 1024;
// DSH resolves this exact, already-normalized provider policy. The older
// {maxAttempts, baseDelayMs} shape left retryableCodes undefined in
// dsh-llm-retry and masked the original quota error.
const DEFAULT_RETRY_POLICY = Object.freeze({
  mode: "normal",
  maxRetries: 2,
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  jitterRatio: 0,
  retryableCodes: Object.freeze(["EMPTY_RESPONSE", "INVALID_TOOL_ARGUMENTS", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"])
});

export const name = "dsh-codex-adapter";
export const inject = ["llm"];
export const Config = Schema.object({
  credentialFile: Schema.string().description("Absolute path of the Codex OAuth document; defaults to $DSH_HOME/.openai-codex-auth.json."),
  displayName: Schema.string().default("Codex").description("Name shown by model-selection surfaces."),
  fastMode: Schema.boolean().default(false).volatile().description("Request Fast for supported Codex chat models. May use more allowance or credits."),
  streamIdleTimeoutMs: Schema.number().min(1_000).max(3_600_000).default(DEFAULT_STREAM_IDLE_TIMEOUT_MS).description("Provider-idle interval before a stream is failed."),
  requestImagePixelBudget: Schema.number().min(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET).description("Total-pixel budget for request images."),
  requestImageMaxBytes: Schema.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_BYTES).description("Per-image byte cap for request images."),
  imagegen: Schema.object({
    enabled: Schema.boolean().default(true).description("Allow the imagegen tool to call the Codex image endpoints."),
    model: Schema.string().default(OPENAI_CODEX_IMAGE_MODEL).description("Image model requested by imagegen.")
  }).default({}).volatile().description("Codex image generation and reference-image editing."),
  search: Schema.object({
    enabled: Schema.boolean().default(true).description("Offer the Codex route to ctx.web; a deployment selects it by naming openai-codex as its search provider."),
    model: Schema.string().default(DEFAULT_SEARCH_MODEL).description("Model the standalone search endpoint runs."),
    mode: Schema.union(SEARCH_MODES).default(DEFAULT_SEARCH_MODE).description("cached uses the server-side index, indexed allows index-only access, live allows fetching pages."),
    contextSize: Schema.union(SEARCH_CONTEXT_SIZES).default(DEFAULT_SEARCH_CONTEXT_SIZE).description("Provider search-context size."),
    maxOutputTokens: Schema.number().step(1).min(1).default(DEFAULT_SEARCH_MAX_OUTPUT_TOKENS).description("Output budget for one search response.")
  }).default({}).volatile().description("Codex web search through the standalone search endpoint.")
});

/**
 * Resolve the Codex credential document path.
 * @param configured - explicit absolute path from configuration, when present.
 * @param env - environment to read `$DSH_HOME` from.
 * @returns the absolute credential document path.
 */
export function credentialPath(configured, env = process.env) {
  if (configured !== undefined) {
    if (!isAbsolute(configured)) throw new Error("dsh-codex-adapter: credentialFile must be an absolute path");
    return configured;
  }
  const home = env.DSH_HOME ? env.DSH_HOME : join(homedir(), ".dsh");
  return join(home, AUTH_FILENAME);
}

/** One stored credential as pi-ai defines it for this route. */
function asCredential(value, filename) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`dsh-codex-adapter: ${filename} must contain an object`);
  }
  if (Object.hasOwn(value, "version") && value.version !== AUTH_FORMAT_VERSION) {
    throw new Error(`dsh-codex-adapter: ${filename} has unsupported auth format version ${String(value.version)}`);
  }
  const credential = Object.hasOwn(value, "version") ? value.credential : value;
  if (typeof credential !== "object" || credential === null || Array.isArray(credential)) {
    throw new Error(`dsh-codex-adapter: ${filename} credential must be an object`);
  }
  if (credential.type !== "oauth") throw new Error(`dsh-codex-adapter: ${filename} credential type must be oauth`);
  for (const key of ["access", "refresh"]) {
    if (typeof credential[key] !== "string" || credential[key] === "") {
      throw new Error(`dsh-codex-adapter: ${filename} credential is missing ${key}`);
    }
  }
  if (typeof credential.expires !== "number" || !Number.isFinite(credential.expires)) {
    throw new Error(`dsh-codex-adapter: ${filename} credential is missing a numeric expires`);
  }
  return credential;
}

/**
 * File-backed pi-ai credential store over the Codex OAuth document.
 *
 * Reads and writes the same document the Codex CLI flow already produced, so an
 * existing login keeps working. Writes are serialized, atomic, and owner-only.
 */
export class CodexCredentialStore {
  /**
   * @param filename - absolute credential document path.
   */
  constructor(filename) {
    this.filename = filename;
    this.tail = Promise.resolve();
  }

  /**
   * Read the stored credential without acquiring the writer lock.
   * @returns the credential, or undefined when no document exists.
   */
  async readCurrent() {
    let text;
    try {
      text = await readFile(this.filename, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return undefined;
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`dsh-codex-adapter: ${this.filename} is not valid JSON`);
    }
    return asCredential(parsed, this.filename);
  }

  /** @inheritdoc */
  async read() {
    return this.readCurrent();
  }

  /** @inheritdoc */
  async list() {
    const credential = await this.readCurrent();
    return credential === undefined ? [] : [{ providerId: OPENAI_CODEX_PROVIDER, type: credential.type }];
  }

  /** @inheritdoc */
  async modify(_providerId, fn, options = {}) {
    const task = this.tail.then(async () => {
      options.signal?.throwIfAborted();
      const current = await this.readCurrent();
      const next = await fn(current);
      options.signal?.throwIfAborted();
      if (next === undefined) return current;
      await this.#write(next);
      return next;
    });
    this.tail = task.catch(() => {});
    return task;
  }

  /** @inheritdoc */
  async delete(_providerId, options = {}) {
    const task = this.tail.then(async () => {
      options.signal?.throwIfAborted();
      await rm(this.filename, { force: true });
    });
    this.tail = task.catch(() => {});
    return task;
  }

  async #write(credential) {
    const directory = dirname(this.filename);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.filename}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ version: AUTH_FORMAT_VERSION, credential })}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, this.filename);
    await chmod(this.filename, 0o600);
  }
}

/**
 * Build the adapter and the profile it serves.
 *
 * The host expects a resolved profile, including per-model failures and image budgets.
 * @param options - store, ambient environment, and display/capability overrides.
 * @returns the registered adapter, its profile, and the pi-ai pieces behind it.
 */
export function createCodexAdapter(options) {
  const { store, env = process.env } = options;
  const authContext = {
    env: async (variable) => env[variable],
    fileExists: async (path) => existsSync(path.startsWith("~") ? join(homedir(), path.slice(1)) : path)
  };
  const auth = { credentials: store, authContext };
  const models = createModels(auth);
  const settings = {
    fastMode: options.fastMode === true,
    displayName: options.displayName ?? "Codex",
    streamIdleTimeoutMs: options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    requestImagePixelBudget: options.requestImagePixelBudget ?? DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
    requestImageMaxBytes: options.requestImageMaxBytes ?? DEFAULT_REQUEST_IMAGE_BYTES
  };
  const provider = withFastMode(openaiCodexProvider(), settings);
  models.setProvider(provider);
  const buildProfile = () => ({
    provider: OPENAI_CODEX_PROVIDER,
    displayName: settings.displayName,
    streamIdleTimeoutMs: settings.streamIdleTimeoutMs,
    requestImagePixelBudget: settings.requestImagePixelBudget,
    maxRequestImageBytes: 20 * 1024 * 1024,
    maxRequestImages: 50,
    imageOffloadCountQuantum: 10,
    requestImageBudgetCount: 20,
    maxImageBytes: settings.requestImageMaxBytes,
    // DSH 0.2.2 uses the old per-image field.
    requestImageMaxBytes: settings.requestImageMaxBytes,
    retryPolicy: DEFAULT_RETRY_POLICY,
    configuredMaxTokens: new Map(),
    piProvider: provider,
    modelErrors: new Map()
  });
  // The adapter memoizes on the profiles map's identity, so a settings change
  // installs a fresh map exactly once and unchanged configuration keeps the
  // memoized snapshot.
  let profiles = new Map([[OPENAI_CODEX_PROVIDER, buildProfile()]]);
  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    resolveApiKey: async (provider) => (await models.getAuth(provider))?.auth.apiKey,
    auth,
    resolveAttachments: options.resolveAttachments,
    resolveImageAccess: options.resolveImageAccess
  });
  return {
    adapter,
    profile: profiles.get(OPENAI_CODEX_PROVIDER),
    models,
    provider,
    /** @param next - resolved settings to apply live. */
    applySettings(next) {
      if (typeof next.fastMode === "boolean") settings.fastMode = next.fastMode;
      settings.displayName = next.displayName ?? settings.displayName;
      settings.streamIdleTimeoutMs = next.streamIdleTimeoutMs ?? settings.streamIdleTimeoutMs;
      settings.requestImagePixelBudget = next.requestImagePixelBudget ?? settings.requestImagePixelBudget;
      settings.requestImageMaxBytes = next.requestImageMaxBytes ?? settings.requestImageMaxBytes;
      profiles = new Map([[OPENAI_CODEX_PROVIDER, buildProfile()]]);
    }
  };
}

/**
 * Register the Codex route on this host.
 * @param ctx - plugin context; `llm` is injected by the composition.
 * @param config - validated plugin configuration.
 */
export function apply(ctx, config = {}) {
  const fileStore = new CodexCredentialStore(credentialPath(config.credentialFile));
  const seam = createSeamStore(OPENAI_CODEX_PROVIDER, fileStore);
  const accounts = createAccounts(seam.store);
  const pool = createPool(accounts, (id, signal) => probeQuota(accounts.forAccount(id), built.models, signal));
  const currentFastMode = () => (config.fastMode?.get?.() ?? config.fastMode) === true;
  const built = createCodexAdapter({
    store: pool.store,
    fastMode: currentFastMode(),
    displayName: config.displayName,
    streamIdleTimeoutMs: config.streamIdleTimeoutMs,
    requestImagePixelBudget: config.requestImagePixelBudget,
    requestImageMaxBytes: config.requestImageMaxBytes,
    resolveAttachments: () => ctx.get("attachments"),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments,
      (hostPath) => ctx.get("fs")?.processPathFromHostPath(hostPath), ref)
  });
  const watcher = installWatcher(ctx, pool);
  installAccountRouting(built.adapter, pool, watcher);
  ctx.llm.registerAdapter([OPENAI_CODEX_PROVIDER], built.adapter);
  const resolveToolToken = async signal => {
    signal?.throwIfAborted();
    const id = await pool.current();
    return pool.run(id, async () => (await built.models.getAuth(OPENAI_CODEX_PROVIDER, { signal }))?.auth.apiKey);
  };

  // Codex serves images from the same credential the model route uses: the
  // OAuth access token the credential store already refreshes authorises
  // `gpt-image-2`, so an image request never needs a second sign-in.
  // Cordis wraps volatile objects in live references. Direct callers may pass plain objects.
  const currentImages = () => ({
    enabled: true, model: OPENAI_CODEX_IMAGE_MODEL,
    ...(config.imagegen?.get?.() ?? config.imagegen)
  });
  const imageSettings = currentImages();
  const imageClient = createCodexImageClient({
    baseUrl: OPENAI_CODEX_BASE_URL,
    model: () => imageSettings.model,
    resolveAccessToken: resolveToolToken
  });
  registerImagegenTool(ctx, { client: imageClient, settings: () => imageSettings });

  // Codex search rides the same credential and stays opt-in by selection: the
  // deployment's `web` row names its provider, and a named provider wins with
  // no ambiguity check, so naming `openai-codex` switches routes and leaving
  // the row alone keeps the existing one.
  const currentSearch = () => ({
    enabled: true, model: DEFAULT_SEARCH_MODEL, mode: DEFAULT_SEARCH_MODE,
    contextSize: DEFAULT_SEARCH_CONTEXT_SIZE, maxOutputTokens: DEFAULT_SEARCH_MAX_OUTPUT_TOKENS,
    ...(config.search?.get?.() ?? config.search)
  });
  const searchSettings = currentSearch();
  const searchProvider = createCodexSearchProvider({
    baseUrl: OPENAI_CODEX_BASE_URL,
    ...searchSettings,
    resolveAccessToken: resolveToolToken,
    resolveRequestId: () => String(ctx.get("agents")?.currentInitiator()?.session.id ?? randomUUID())
  });
  registerCodexSearchProvider(ctx, searchProvider);

  // Inside a harness the credential lives in one ctx.credentials record, so a
  // sign-in has a single writer and the authorization seam can confirm it.
  const restore = () => pool.schedule().catch(() => ctx.logger?.warn?.("Codex quota timers could not be restored"));
  ctx.inject(["credentials"], (credentialsCtx) => {
    seam.useCredentials(credentialsCtx.credentials);
    void restore();
  });
  ctx.effect(() => {
    void restore();
    return () => pool.dispose();
  }, "dsh-codex-adapter: quota recovery");

  const auth = createCodexAuth({ store: {
    ...pool.store,
    async modify(...args) {
      const credential = await accounts.loginStore.modify(...args);
      await pool.schedule();
      return credential;
    },
    async delete() { await pool.remove(await pool.current()); }
  } });
  const controller = createLoginController({
    // The host may own the shared key with a single-grant writer. The settings
    // controller owns this attempt and supplies its own cancellation signal.
    begin: ({ method, interaction }) => accounts.verifySignIn(() =>
      auth.login(interaction, method === "oauth" ? "oauth" : "api_key"))
  });
  ctx.effect(() => () => controller.cancel(), "dsh-codex-adapter: sign-in");
  const cache = createUsageService({ store: pool.store, models: built.models });
  const usage = { ...cache, async snapshot(options) {
    return pool.run(await pool.current(), () => cache.snapshot(options));
  } };
  ctx.effect(() => () => usage.dispose(), "dsh-codex-adapter: usage");
  const features = createFeatureSettings(() => ctx.get("settings"), () => ({ fastMode: currentFastMode(), imagegen: imageSettings, search: searchSettings }), ctx.fiber?.entry?.options.id);
  registerSettingsChannel(ctx, createSurfaceHandler({ auth, controller, usage, features, pool, watcher }));

  // The provider-owned login, reachable by any authorization surface the
  // deployment mounts.
  registerAuthorizationFlow(ctx, {
    provider: OPENAI_CODEX_PROVIDER,
    label: config.displayName ?? "Codex",
    methods: [{ id: "oauth", label: "Sign in with ChatGPT" }],
    run: (session) => auth.login({
      signal: session.signal,
      notify: (event) => session.notify(translateNotice(event)),
      prompt: (prompt) => session.prompt({ ...translatePrompt(prompt), signal: prompt.signal })
    }, session.method)
  });

  installSettingsSection(ctx, {
    onResolved() {
      built.applySettings({ fastMode: currentFastMode() });
      Object.assign(imageSettings, currentImages());
      Object.assign(searchSettings, currentSearch());
      searchProvider.applySettings(searchSettings);
    }
  });

  ctx.logger?.debug?.(`dsh-codex-adapter: registered ${built.profile.provider} (${built.profile.displayName}), ${IMAGEGEN_TOOL_NAME}, and the ${OPENAI_CODEX_SEARCH_PROVIDER} web search route`);
}

export { SETTINGS_NAMESPACE };
export {
  IMAGEGEN_TOOL_NAME,
  OPENAI_CODEX_IMAGE_MODEL,
  MAX_REFERENCE_IMAGES,
  createCodexImageClient,
  createImagegenTool,
  imageEndpoint,
  registerImagegenTool
} from "./images.js";
export {
  DEFAULT_SEARCH_MODEL,
  OPENAI_CODEX_SEARCH_PROVIDER,
  SEARCH_PATH,
  createCodexSearchProvider,
  externalWebAccess,
  mapCodexSearchResponse,
  registerCodexSearchProvider,
  searchEndpoint
} from "./search.js";
