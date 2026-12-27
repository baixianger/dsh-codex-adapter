/** The LLM route this adapter serves. */
export declare const OPENAI_CODEX_PROVIDER: "openai-codex";
/** ChatGPT Codex backend base URL shared by the model route and the image endpoints. */
export declare const OPENAI_CODEX_BASE_URL: "https://chatgpt.com/backend-api/codex";
/** Credential document filename below the harness home. */
export declare const AUTH_FILENAME: ".openai-codex-auth.json";
/** Credential document format version. */
export declare const AUTH_FORMAT_VERSION: 1;

export declare const name = "dsh-codex-adapter";
export declare const inject: readonly ["llm"];

export interface DshCodexAdapterConfig {
  /** Absolute path of the Codex OAuth document; defaults to `$DSH_HOME/.openai-codex-auth.json`. */
  credentialFile?: string;
  /** Name shown by model-selection surfaces. */
  displayName?: string;
  /** Request Fast service on supported chat models. Defaults to false. */
  fastMode?: boolean;
  /** Provider-idle interval before a stream is failed. */
  streamIdleTimeoutMs?: number;
  /** Total-pixel budget for request images. */
  requestImagePixelBudget?: number;
  /** Per-image byte cap for request images. */
  requestImageMaxBytes?: number;
  /** Codex image generation and reference-image editing. */
  imagegen?: {
    /** Allow the `imagegen` tool to call the Codex image endpoints. */
    enabled?: boolean;
    /** Image model requested by `imagegen`. */
    model?: string;
  };
  /** Codex web search through the standalone search endpoint. */
  search?: {
    /** Offer the route to `ctx.web`; a deployment selects it by name. */
    enabled?: boolean;
    /** Model the standalone search endpoint runs. */
    model?: string;
    /** `cached`, `indexed`, or `live`. */
    mode?: "cached" | "indexed" | "live";
    /** Provider search-context size. */
    contextSize?: "low" | "medium" | "high";
    /** Output budget for one search response. */
    maxOutputTokens?: number;
  };
}
export declare const Config: import("@standard-schema/spec").StandardSchemaV1<unknown, DshCodexAdapterConfig>;

/**
 * Resolve the Codex credential document path.
 * @param configured - explicit absolute path from configuration, when present.
 * @param env - environment to read `$DSH_HOME` from.
 * @returns the absolute credential document path.
 */
export declare function credentialPath(configured?: string, env?: Record<string, string | undefined>): string;

/** One stored OAuth credential as pi-ai defines it. */
export interface CodexOAuthCredential {
  type: "oauth";
  access: string;
  refresh: string;
  expires: number;
  accountId?: string;
  idToken?: string;
  email?: string;
}

/** File-backed pi-ai credential store over the Codex OAuth document. */
export declare class CodexCredentialStore {
  /** Absolute credential document path. */
  readonly filename: string;
  /**
   * @param filename - absolute credential document path.
   */
  constructor(filename: string);
  /** Read the stored credential without acquiring the writer lock. */
  readCurrent(): Promise<CodexOAuthCredential | undefined>;
  read(): Promise<CodexOAuthCredential | undefined>;
  list(): Promise<Array<{ providerId: string; type: "oauth" }>>;
  modify(
    providerId: string,
    fn: (current: CodexOAuthCredential | undefined) => Promise<CodexOAuthCredential | undefined>,
    options?: { signal?: AbortSignal }
  ): Promise<CodexOAuthCredential | undefined>;
  delete(providerId?: string, options?: { signal?: AbortSignal }): Promise<void>;
}

/** The pi-ai pieces behind one built adapter. */
export interface BuiltCodexAdapter {
  adapter: unknown;
  profile: Record<string, unknown> & { provider: string; displayName: string; modelErrors: Map<string, string> };
  models: unknown;
  provider: unknown;
  applySettings(next: Pick<DshCodexAdapterConfig, 'fastMode' | 'displayName' | 'streamIdleTimeoutMs' | 'requestImagePixelBudget' | 'requestImageMaxBytes'>): void;
}

/**
 * Build the adapter and the profile it serves, complete against
 * `@deepseek-ai/dsh-llm-pi-ai` 0.2.2 and 0.3.0-rc.1.
 * @param options - store, ambient environment, and display/capability overrides.
 * @returns the registered adapter, its profile, and the pi-ai pieces behind it.
 */
export declare function createCodexAdapter(options: {
  store: CodexCredentialStore;
  env?: Record<string, string | undefined>;
  fastMode?: boolean;
  displayName?: string;
  streamIdleTimeoutMs?: number;
  requestImagePixelBudget?: number;
  requestImageMaxBytes?: number;
  resolveAttachments?: import("@deepseek-ai/dsh-llm-pi-ai").PiAiAdapterOptions["resolveAttachments"];
  resolveImageAccess?: import("@deepseek-ai/dsh-llm-pi-ai").PiAiAdapterOptions["resolveImageAccess"];
}): BuiltCodexAdapter;

/** Register the Codex route on this host. */
export declare function apply(ctx: import("@deepseek-ai/cordis").Context, config?: DshCodexAdapterConfig): void;
