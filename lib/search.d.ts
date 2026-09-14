/**
 * Types for the Codex web search module.
 * @module dsh-codex-adapter/search
 */

import type { WebSearchProvider } from "@deepseek-ai/dsh-web";

/** Provider id a deployment names to select this route. */
export declare const OPENAI_CODEX_SEARCH_PROVIDER: "openai-codex";

/** Search endpoint path appended to the configured Codex base URL. */
export declare const SEARCH_PATH: "/alpha/search";

/** Default model the standalone search endpoint runs. */
export declare const DEFAULT_SEARCH_MODEL: "gpt-5.6-sol";

/** Default search mode, matching the official local Codex client. */
export declare const DEFAULT_SEARCH_MODE: "cached";

/** Default provider search-context size. */
export declare const DEFAULT_SEARCH_CONTEXT_SIZE: "medium";

/** Default output budget for one standalone search response. */
export declare const DEFAULT_SEARCH_MAX_OUTPUT_TOKENS: 10000;

/** Values accepted by the endpoint's `search_context_size` field. */
export declare const SEARCH_CONTEXT_SIZES: readonly ["low", "medium", "high"];

/** Values accepted by this plugin's `search.mode` setting. */
export declare const SEARCH_MODES: readonly ["cached", "indexed", "live"];

/** Search mode setting. */
export type SearchMode = (typeof SEARCH_MODES)[number];

/** Endpoint URL for the standalone search route. */
export declare function searchEndpoint(baseUrl: string): string;

/** The endpoint's `external_web_access` value for one mode. */
export declare function externalWebAccess(mode: string): boolean | "indexed";

/** The URL when it is an absolute HTTP(S) URL, otherwise `undefined`. */
export declare function citeableUrl(value: unknown): string | undefined;

/** One mapped search outcome. */
export interface CodexSearchResult {
  readonly content?: string;
  readonly sources: readonly {
    readonly url: string;
    readonly title?: string;
    readonly snippet?: string;
  }[];
  readonly truncated: false;
}

/** Map a parsed search response into the `ctx.web` result shape. */
export declare function mapCodexSearchResponse(value: unknown): CodexSearchResult;

/** Options for {@link createCodexSearchProvider}. */
export interface CodexSearchProviderOptions {
  /** Codex backend base URL, without a trailing slash. */
  readonly baseUrl: string;
  /** Resolve the current OAuth access token, refreshing it when needed. */
  resolveAccessToken(signal?: AbortSignal): Promise<string | undefined>;
  /** Stable id for one search request; defaults to a random UUID. */
  resolveRequestId?: () => string;
  /** Whether the provider may be selected at all. */
  readonly enabled?: boolean;
  /** Model the endpoint runs. */
  readonly model?: string;
  /** `cached`, `indexed`, or `live`. */
  readonly mode?: SearchMode;
  /** Provider search-context size. */
  readonly contextSize?: "low" | "medium" | "high";
  /** Output budget for one response. */
  readonly maxOutputTokens?: number;
  /** Request transport; defaults to the global fetch. */
  readonly requestFetch?: typeof fetch;
}

/** A `ctx.web` search provider that also accepts live settings. */
export interface CodexSearchProvider extends WebSearchProvider {
  /** Apply a committed settings change to the next search. */
  applySettings(next: {
    readonly enabled?: boolean;
    readonly model?: string;
    readonly mode?: SearchMode;
    readonly contextSize?: "low" | "medium" | "high";
    readonly maxOutputTokens?: number;
  }): void;
}

/** Build the Codex search provider. */
export declare function createCodexSearchProvider(options: CodexSearchProviderOptions): CodexSearchProvider;

/** Register the provider once `ctx.web` is available. */
export declare function registerCodexSearchProvider(ctx: unknown, provider: CodexSearchProvider): () => void;
