/** Authorization operations for the Codex route. */
import type { CodexOAuthCredential } from "./index.js";
import type { CodexCredentialStoreLike } from "./credentials.js";

/** Non-secret credential metadata. */
export interface CodexAuthStatus {
  authenticated: boolean;
  document?: string;
  account?: string | null;
  expiresAt?: number;
  expiresAtIso?: string;
  expired?: boolean;
  hasRefreshToken?: boolean;
}

/** Where the Codex CLI keeps its own login document. */
export declare function codexCliAuthPath(env?: Record<string, string | undefined>): string;

/**
 * Map a Codex CLI `auth.json` document onto one pi-ai OAuth credential.
 * @param document - parsed CLI document.
 * @param now - clock used when the access token carries no readable expiry.
 * @returns the credential to store.
 */
export declare function credentialFromCodexCli(document: unknown, now?: number): CodexOAuthCredential;

/** One provider-issued prompt during login. */
export type CodexAuthPrompt =
  | { type: "text"; message: string; placeholder?: string }
  | { type: "secret"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: ReadonlyArray<{ id: string; label: string; description?: string }> }
  | { type: "manual_code"; message: string; placeholder?: string };

/** One provider-issued notification during login. */
export type CodexAuthEvent =
  | { type: "info"; message: string; links?: ReadonlyArray<{ url: string; label?: string }> }
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string }
  | { type: "progress"; message: string };

/** Callbacks the login flow drives. */
export interface CodexAuthInteraction {
  signal?: AbortSignal;
  prompt(prompt: CodexAuthPrompt): Promise<string>;
  notify(event: CodexAuthEvent): void;
}

/** Authorization surface over one credential store. */
export interface CodexAuth {
  status(now?: number): Promise<CodexAuthStatus>;
  importFrom(path?: string): Promise<CodexOAuthCredential>;
  login(interaction: CodexAuthInteraction, type?: "oauth" | "api_key"): Promise<CodexOAuthCredential>;
  logout(): Promise<void>;
}

/**
 * Build the authorization surface over one credential store.
 * @param options - credential store, environment, and an optional Models stand-in.
 * @returns status, login, logout, and import operations.
 */
export declare function createCodexAuth(options: {
  store: CodexCredentialStoreLike & { filename?: string };
  env?: Record<string, string | undefined>;
  models?: unknown;
}): CodexAuth;
