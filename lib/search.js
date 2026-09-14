/**
 * Codex standalone web search.
 *
 * The ChatGPT Codex backend exposes the search endpoint the official local
 * client uses at `{base}/alpha/search`. It answers with provider-generated
 * answer text plus a list of citeable results, and it authorises with the same
 * OAuth access token the model and image routes use.
 *
 * This module registers that endpoint as a `ctx.web` search provider, so the
 * harness's own `web_search` tool selects it. Selection is explicit: the
 * deployment's `web` row names a provider (`searchProvider`), and a named
 * provider wins without an ambiguity check, so registering this one leaves an
 * existing route untouched until it is named.
 *
 * @module dsh-codex-adapter/search
 */

import { randomUUID } from "node:crypto";
import { WebError } from "@deepseek-ai/dsh-web";
import { accountIdFromAccessToken } from "./images.js";

/** Provider id a deployment names to select this route. */
export const OPENAI_CODEX_SEARCH_PROVIDER = "openai-codex";

/** Search endpoint path appended to the configured Codex base URL. */
export const SEARCH_PATH = "/alpha/search";

/** Default model the standalone search endpoint runs. */
export const DEFAULT_SEARCH_MODEL = "gpt-5.6-sol";

/** Default search mode, matching the official local Codex client. */
export const DEFAULT_SEARCH_MODE = "cached";

/** Default provider search-context size. */
export const DEFAULT_SEARCH_CONTEXT_SIZE = "medium";

/** Default output budget for one standalone search response. */
export const DEFAULT_SEARCH_MAX_OUTPUT_TOKENS = 10_000;

/** Values accepted by the endpoint's `search_context_size` field. */
export const SEARCH_CONTEXT_SIZES = ["low", "medium", "high"];

/** Values accepted by this plugin's `search.mode` setting. */
export const SEARCH_MODES = ["cached", "indexed", "live"];

/**
 * Join the configured base URL with the search endpoint path.
 * @param baseUrl - Codex backend base URL.
 * @returns the absolute search endpoint URL.
 */
export function searchEndpoint(baseUrl) {
  const base = String(baseUrl ?? "").replace(/\/+$/u, "");
  if (base.length === 0) throw new Error("dsh-codex-adapter: the Codex base URL is empty");
  return `${base}${SEARCH_PATH}`;
}

/**
 * Convert this plugin's mode setting to the endpoint's `external_web_access` field.
 * @param mode - `cached`, `indexed`, or `live`.
 * @returns `false` for the cached index, `"indexed"` for index-only access, `true` for live fetching.
 */
export function externalWebAccess(mode) {
  switch (mode) {
    case "cached":
      return false;
    case "indexed":
      return "indexed";
    case "live":
      return true;
    default:
      throw new Error(`dsh-codex-adapter: unknown search mode ${JSON.stringify(mode)}`);
  }
}

/** Whether an opaque value is a non-array record. */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read an optional non-empty string field. */
function optionalString(record, key) {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Accept only citeable HTTP(S) URLs from opaque result records. */
export function citeableUrl(value) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Map the endpoint's forward-compatible result records into a web search result.
 *
 * Unknown record types and fields are ignored, so a server-side addition does
 * not break this route; malformed envelope fields fail at the network boundary.
 * `truncated` stays `false` because `ctx.web` owns `maxResults` enforcement.
 * @param value - parsed response JSON.
 * @returns the answer text, when present, and the citeable sources.
 */
export function mapCodexSearchResponse(value) {
  if (!isRecord(value) || typeof value.output !== "string") {
    throw new WebError("OpenAI Codex returned a search response without string output", "WEB_PROVIDER_ERROR");
  }
  const rawResults = value.results;
  if (rawResults !== undefined && !Array.isArray(rawResults)) {
    throw new WebError("OpenAI Codex returned a search response with non-array results", "WEB_PROVIDER_ERROR");
  }
  const sources = [];
  const seen = new Set();
  for (const item of rawResults ?? []) {
    if (!isRecord(item) || item.type !== "text_result") continue;
    const url = citeableUrl(item.url);
    if (url === undefined || seen.has(url)) continue;
    seen.add(url);
    const title = optionalString(item, "title");
    const snippet = optionalString(item, "snippet");
    sources.push({
      url,
      ...(title === undefined ? {} : { title }),
      ...(snippet === undefined ? {} : { snippet })
    });
  }
  return {
    ...(value.output.length === 0 ? {} : { content: value.output }),
    sources,
    truncated: false
  };
}

/** Keep provider diagnostics bounded and remove JWT-like material. */
function providerMessage(value) {
  if (!isRecord(value)) return undefined;
  const error = value.error;
  const message = typeof error === "string"
    ? error
    : typeof error?.message === "string"
      ? error.message
      : typeof value.message === "string"
        ? value.message
        : undefined;
  return message?.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[REDACTED]").slice(0, 1000);
}

/** Stable cancellation error for every provider phase. */
function searchAborted(signal, fallback) {
  return new WebError("OpenAI Codex search aborted", "WEB_ABORTED", {
    cause: signal?.aborted === true ? signal.reason : fallback
  });
}

/** Throw the provider's stable cancellation error when the caller already aborted. */
function throwIfSearchAborted(signal) {
  if (signal?.aborted === true) throw searchAborted(signal);
}

/** True for transport cancellation, including native fetch's DOMException. */
function isAbortError(error) {
  return typeof error === "object" && error !== null && error.name === "AbortError";
}

/** Race an asynchronous credential refresh against caller cancellation. */
function abortable(operation, signal) {
  if (signal === undefined) return operation;
  if (signal.aborted) return Promise.reject(searchAborted(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(searchAborted(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

/**
 * Build the Codex search provider.
 * @param options - endpoint policy, deployment tunables, and credential resolver.
 * @returns a `ctx.web` search provider.
 */
export function createCodexSearchProvider(options) {
  const { baseUrl } = options;
  const requestFetch = options.requestFetch ?? globalThis.fetch;
  const resolveRequestId = options.resolveRequestId ?? (() => randomUUID());
  const settings = {
    enabled: options.enabled ?? true,
    model: options.model ?? DEFAULT_SEARCH_MODEL,
    mode: options.mode ?? DEFAULT_SEARCH_MODE,
    contextSize: options.contextSize ?? DEFAULT_SEARCH_CONTEXT_SIZE,
    maxOutputTokens: options.maxOutputTokens ?? DEFAULT_SEARCH_MAX_OUTPUT_TOKENS
  };
  return {
    id: OPENAI_CODEX_SEARCH_PROVIDER,
    /** Local configuration only; credential presence is resolved per request. */
    available() {
      return settings.enabled !== false
        && typeof settings.model === "string"
        && settings.model.length > 0
        && Number.isInteger(settings.maxOutputTokens)
        && settings.maxOutputTokens > 0;
    },
    /** Live settings, so a committed change reaches the next search. */
    applySettings(next) {
      settings.enabled = next.enabled ?? settings.enabled;
      settings.model = next.model ?? settings.model;
      settings.mode = next.mode ?? settings.mode;
      settings.contextSize = next.contextSize ?? settings.contextSize;
      settings.maxOutputTokens = next.maxOutputTokens ?? settings.maxOutputTokens;
    },
    /** @inheritdoc */
    async search(request, signal) {
      throwIfSearchAborted(signal);
      if (settings.enabled === false) throw new WebError("OpenAI Codex search is disabled in settings", "WEB_PROVIDER_ERROR");
      let access;
      try {
        access = await abortable(Promise.resolve(options.resolveAccessToken(signal)), signal);
      } catch (error) {
        if (error instanceof WebError) throw error;
        if (signal?.aborted === true || isAbortError(error)) throw searchAborted(signal, error);
        throw new WebError("OpenAI Codex search credential resolution failed", "WEB_PROVIDER_ERROR", { cause: error });
      }
      if (typeof access !== "string" || access.length === 0) {
        throw new WebError('OpenAI Codex search is signed out; run "dsh-codex-adapter login"', "WEB_PROVIDER_CREDENTIAL_MISSING");
      }
      throwIfSearchAborted(signal);
      const body = {
        id: String(resolveRequestId()),
        model: settings.model,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: request.query }] }],
        commands: { search_query: [{ q: request.query }] },
        settings: {
          search_context_size: settings.contextSize,
          allowed_callers: ["direct"],
          external_web_access: externalWebAccess(settings.mode)
        },
        max_output_tokens: settings.maxOutputTokens
      };
      const headers = {
        authorization: `Bearer ${access}`,
        "content-type": "application/json",
        accept: "application/json",
        originator: "deepseek-harness"
      };
      const accountId = accountIdFromAccessToken(access);
      if (accountId !== undefined) headers["chatgpt-account-id"] = accountId;
      throwIfSearchAborted(signal);
      let response;
      try {
        response = await requestFetch(searchEndpoint(baseUrl), {
          method: "POST",
          redirect: "error",
          headers,
          body: JSON.stringify(body),
          ...(signal === undefined ? {} : { signal })
        });
      } catch (error) {
        if (signal?.aborted === true || isAbortError(error)) throw searchAborted(signal, error);
        throw new WebError("OpenAI Codex search request failed", "WEB_PROVIDER_ERROR", { cause: error });
      }
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        if (signal?.aborted === true || isAbortError(error)) throw searchAborted(signal, error);
        throw new WebError(`OpenAI Codex returned an unprocessable search response (HTTP ${response.status})`, "WEB_PROVIDER_ERROR", { cause: error });
      }
      if (response.ok !== true) {
        const detail = providerMessage(payload);
        const message = detail === undefined
          ? `OpenAI Codex search failed (HTTP ${response.status})`
          : `OpenAI Codex search failed (HTTP ${response.status}): ${detail}`;
        const credential = response.status === 401 || response.status === 403;
        throw new WebError(
          credential ? `${message}; sign in again with "dsh-codex-adapter login"` : message,
          credential ? "WEB_PROVIDER_CREDENTIAL_MISSING" : "WEB_PROVIDER_ERROR"
        );
      }
      return mapCodexSearchResponse(payload);
    }
  };
}

/**
 * Register a Codex search provider on `ctx.web`.
 *
 * `web` is an optional dependency: the model route and image tool work without
 * it, so this waits for the service instead of making the whole plugin wait.
 * @param ctx - plugin context.
 * @param provider - the provider built by {@link createCodexSearchProvider}.
 * @returns the registration disposer.
 */
export function registerCodexSearchProvider(ctx, provider) {
  return ctx.inject(["web"], (webCtx) => webCtx.web.registerSearchProvider(provider));
}
