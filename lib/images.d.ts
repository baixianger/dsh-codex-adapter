/**
 * Types for the Codex image generation module.
 * @module dsh-codex-adapter/images
 */

/** Stable Codex-compatible tool name. */
export declare const IMAGEGEN_TOOL_NAME: "imagegen";

/** Image model served by the ChatGPT Codex subscription endpoints. */
export declare const OPENAI_CODEX_IMAGE_MODEL: "gpt-image-2";

/** Generation endpoint path appended to the configured Codex base URL. */
export declare const IMAGE_GENERATIONS_PATH: "/images/generations";

/** Reference-image edit endpoint path appended to the configured Codex base URL. */
export declare const IMAGE_EDITS_PATH: "/images/edits";

/** Reference-image ceiling accepted by the Codex image endpoints. */
export declare const MAX_REFERENCE_IMAGES: 5;

/** Upper bound for one decoded PNG. */
export declare const MAX_IMAGE_BYTES: number;

/** Endpoint URL for one image operation. */
export declare function imageEndpoint(baseUrl: string, editing: boolean): string;

/** ChatGPT account id carried by an OAuth access token, when its claims are readable. */
export declare function accountIdFromAccessToken(access: string): string | undefined;

/** Media type sniffed from leading bytes, or `undefined` for a non-image. */
export declare function imageMediaType(data: Uint8Array): string | undefined;

/** Workspace-relative fallback name for a generated PNG. */
export declare function defaultImageOutputPath(now?: Date, id?: string): string;

/** Normalised `imagegen` arguments. */
export interface ImagegenArgs {
  readonly prompt: string;
  readonly referenced_image_paths?: readonly string[];
  readonly num_last_images_to_include?: number;
  readonly output_path?: string;
}

/** Validate and normalise raw `imagegen` arguments. */
export declare function parseImagegenArgs(raw: unknown): ImagegenArgs;

/** Options for {@link createCodexImageClient}. */
export interface CodexImageClientOptions {
  /** Codex backend base URL, without a trailing slash. */
  readonly baseUrl: string;
  /** Resolve the current OAuth access token, refreshing it when needed. */
  resolveAccessToken(signal?: AbortSignal): Promise<string | undefined>;
  /** Image model, or a getter so live settings apply to the next request. */
  readonly model?: string | (() => string);
  /** Request transport; defaults to the global fetch. */
  readonly requestFetch?: typeof fetch;
}

/** OAuth-backed client for the two fixed Codex image endpoints. */
export interface CodexImageClient {
  /** Image model the next request would use. */
  readonly model: string;
  /** Generate a new image, or edit the supplied `data:` URL references. */
  generate(prompt: string, images: readonly string[], signal?: AbortSignal): Promise<Buffer>;
}

/** Build the OAuth-backed image client. */
export declare function createCodexImageClient(options: CodexImageClientOptions): CodexImageClient;

/** Structured result of one `imagegen` call. */
export interface ImagegenValue {
  readonly prompt: string;
  readonly model: string;
  readonly image: {
    readonly attachmentId: string;
    readonly mediaType: "image/png";
    readonly bytes: number;
    readonly width: number;
    readonly height: number;
    readonly name?: string;
  };
  file?: { readonly path: string; readonly operation: "create" | "update" };
  writeError?: string;
}

/** Transcript content for one `imagegen` result. */
export declare function imagegenContent(value: ImagegenValue): readonly unknown[];

/** Options for {@link createImagegenTool} and {@link registerImagegenTool}. */
export interface ImagegenToolOptions {
  /** Image client the tool calls. */
  readonly client: CodexImageClient;
  /** Live settings read on every call. */
  settings(): { readonly enabled: boolean; readonly model: string };
}

/** Build the `imagegen` tool definition. */
export declare function createImagegenTool(ctx: unknown, options: ImagegenToolOptions): unknown;

/** Register `imagegen` once `tools`, `fs`, and `attachments` are available. */
export declare function registerImagegenTool(ctx: unknown, options: ImagegenToolOptions): () => void;
