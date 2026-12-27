/** Host-side settings, authorization, and channel surfaces for the Codex route. */
import type { Context } from "@deepseek-ai/cordis";

/** Settings namespace whose section this package owns. */
export declare const SETTINGS_NAMESPACE: "dsh-codex-adapter";

/** One login attempt's state as a surface reads it. */
export interface CodexLoginState {
  phase: "idle" | "running" | "authorized" | "cancelled" | "failed";
  revision?: number;
  startedAt?: number;
  expiresAt?: number;
  notices: ReadonlyArray<{ message: string; url?: string; code?: string }>;
  prompt: { kind: string; message: string; placeholder?: string; options?: ReadonlyArray<{ id: string; label: string }> } | null;
  error?: string;
}

/** The controller a settings surface drives. */
export interface CodexLoginController {
  begin(method: string): CodexLoginState;
  state(): CodexLoginState;
  answer(value: string): CodexLoginState;
  cancel(): CodexLoginState;
}

/**
 * One login attempt's state machine.
 * @param options - how to start and withdraw one attempt.
 * @returns the controller a settings surface drives.
 */
export declare function createLoginController(options: {
  timeoutMs?: number;
  begin(input: { method: string; signal: AbortSignal; interaction: { signal: AbortSignal; notify(notice: unknown): void; prompt(prompt: unknown): Promise<string> } }): Promise<unknown>;
  cancel?(): void;
}): CodexLoginController;

type SwitchingMode = "priority" | "sticky" | "manual";

/** Build the `/dsh-codex-adapter` channel handler. */
export declare function createSurfaceHandler(options: {
  auth: {
    status(): Promise<unknown>;
    importFrom(path?: string): Promise<{ email?: string; accountId?: string }>;
    logout(): Promise<void>;
  };
  controller: CodexLoginController;
  watcher?: {
    snapshot(): Promise<{ available: boolean; sessionId?: string; state: "off" | "watching" | "waiting" | "paused"; resetAt?: number }>;
    sessions?(signal?: AbortSignal): Promise<ReadonlyArray<{ id: string; title: string | null; model: string; running: boolean }>>;
    bind(sessionId: string): Promise<unknown>;
    unbind(sessionId: string): Promise<unknown>;
  };
  pool?: {
    snapshot(): Promise<{
      mode: SwitchingMode;
      accounts: ReadonlyArray<{ id: string; label: string; active: boolean; primary: boolean; resetAt?: number; unavailable?: boolean }>;
    }>;
    prefer(id: string): Promise<boolean>;
    remove(id: string): Promise<unknown>;
    setMode(mode: SwitchingMode): Promise<unknown>;
  };
  usage?: { snapshot(options?: { force?: boolean }): Promise<unknown>; invalidate(): void };
  features?: { read(): unknown; update(input: any): Promise<unknown> };
}): (endpoint: string, payload: unknown) => Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string; details: object } }>;

/** Publish the plugin-owned settings section. */
export declare function installSettingsSection(ctx: Context, options: {
  onResolved(): void;
}): void;

/** Register this route's sign-in with the harness authorization seam. */
export declare function registerAuthorizationFlow(ctx: Context, options: {
  provider: string;
  label: string;
  methods: ReadonlyArray<{ id: string; label: string }>;
  run(session: { method: string; signal: AbortSignal; notify(notice: unknown): void; prompt(prompt: unknown): Promise<string> }): Promise<void>;
}): void;

/** Publish the settings channel on the web carrier. */
export declare function registerSettingsChannel(ctx: Context, handler: unknown): void;

/** Translate one pi-ai login notice into the seam's notice shape. */
export declare function translateNotice(event: any): { message: string; url?: string; code?: string };

/** Translate one pi-ai login prompt into the seam's prompt shape. */
export declare function translatePrompt(prompt: any): { kind: string; message: string; placeholder?: string; options?: ReadonlyArray<{ id: string; label: string }> };

/** Read and update the plugin's narrow capability settings through the host. */
export declare function createFeatureSettings(getSettings: () => any, fallback: () => any, entryId?: string): {
  read(): { writable: boolean; revision?: number; fastMode: boolean; imagegen: { enabled: boolean; model?: string }; search: { enabled: boolean; mode: string } };
  update(input: { revision: number } & ({ field: "fastMode"; value: boolean } | { field: "imagegen.enabled" | "search.enabled" | "search.mode"; value: boolean | string })): Promise<unknown>;
};
