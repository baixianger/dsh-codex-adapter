/**
 * Authorization operations for the Codex route: status, login, logout, and an
 * offline import of the Codex CLI's own login document.
 *
 * The adapter itself only reads the credential document; this module owns the
 * paths that create or replace it, so a deployment can recover without
 * reinstalling another bundle.
 * @module dsh-codex-adapter/auth
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { OPENAI_CODEX_PROVIDER } from "./index.js";

const ACCESS_TOKEN_TTL_MS = 3_600_000;

/**
 * Read one JWT's claims without verifying it. The claims are metadata (expiry,
 * account email) read from a token the deployment already trusts; nothing here
 * makes a trust decision.
 * @param token - encoded JWT.
 * @returns the decoded payload, or undefined when it is not a readable JWT.
 */
export function jwtClaims(token) {
  if (typeof token !== "string") return undefined;
  const payload = token.split(".")[1];
  if (payload === undefined) return undefined;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

/** Display metadata only; decoded claims never authorize a request. */
export function accountLabel(credential) {
  const access = jwtClaims(credential.access);
  const identity = jwtClaims(credential.idToken);
  for (const value of [credential.email, identity?.email, access?.email, access?.["https://api.openai.com/profile"]?.email, credential.accountId]) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

/**
 * Where the Codex CLI keeps its own login document.
 * @param env - environment to read `$CODEX_HOME` from.
 * @returns absolute path of the CLI's `auth.json`.
 */
export function codexCliAuthPath(env = process.env) {
  const home = env.CODEX_HOME ? env.CODEX_HOME : join(homedir(), ".codex");
  return join(home, "auth.json");
}

/**
 * Map a Codex CLI `auth.json` document onto one pi-ai OAuth credential.
 * @param document - parsed CLI document.
 * @param now - clock used when the access token carries no readable expiry.
 * @returns the credential to store.
 */
export function credentialFromCodexCli(document, now = Date.now()) {
  const tokens = document?.tokens;
  if (typeof tokens !== "object" || tokens === null || Array.isArray(tokens)) {
    throw new Error("dsh-codex-adapter: the Codex CLI document has no tokens object");
  }
  const access = tokens.access_token;
  const refresh = tokens.refresh_token;
  if (typeof access !== "string" || access === "") throw new Error("dsh-codex-adapter: the Codex CLI document has no access token");
  if (typeof refresh !== "string" || refresh === "") throw new Error("dsh-codex-adapter: the Codex CLI document has no refresh token");
  const accessClaims = jwtClaims(access) ?? {};
  const identityClaims = jwtClaims(tokens.id_token) ?? {};
  const expires = typeof accessClaims.exp === "number" ? accessClaims.exp * 1000 : now + ACCESS_TOKEN_TTL_MS;
  return {
    type: "oauth",
    access,
    refresh,
    expires,
    ...(typeof tokens.account_id === "string" && tokens.account_id !== "" ? { accountId: tokens.account_id } : {}),
    ...(typeof tokens.id_token === "string" && tokens.id_token !== "" ? { idToken: tokens.id_token } : {}),
    ...(typeof identityClaims.email === "string" && identityClaims.email !== "" ? { email: identityClaims.email } : {})
  };
}

/**
 * Build the authorization surface over one credential store.
 * @param options - credential store, environment, and an optional Models stand-in.
 * @returns status, login, logout, and import operations.
 */
export function createCodexAuth(options) {
  const { store, env = process.env } = options;
  const models = options.models ?? createModels({
    credentials: store,
    authContext: { env: async (name) => env[name], fileExists: async () => false }
  });
  if (options.models === undefined) models.setProvider(openaiCodexProvider());
  return {
    /**
     * Describe the stored credential without exposing it.
     * @param now - clock for the expiry comparison.
     * @returns metadata a human or script may read safely.
     */
    async status(now = Date.now()) {
      // The running plugin uses pi-ai's store contract, not the file store's
      // private readCurrent helper. This also follows late-bound credentials.
      const credential = await store.read(OPENAI_CODEX_PROVIDER);
      // A credential-record store has no document path; report none rather than
      // an undefined field the settings card would render as text.
      const document = typeof store.filename === "string" ? store.filename : undefined;
      if (credential?.type !== "oauth") return { authenticated: false, document };
      return {
        authenticated: true,
        document,
        account: accountLabel(credential),
        expiresAt: credential.expires,
        expiresAtIso: new Date(credential.expires).toISOString(),
        expired: credential.expires <= now,
        hasRefreshToken: typeof credential.refresh === "string" && credential.refresh !== ""
      };
    },

    /**
     * Import the Codex CLI's login into this adapter's document.
     * @param path - CLI document path; defaults to `$CODEX_HOME/auth.json`.
     * @returns the stored credential.
     */
    async importFrom(path = codexCliAuthPath(env)) {
      let parsed;
      try {
        parsed = JSON.parse(await readFile(path, "utf8"));
      } catch (error) {
        if (error?.code === "ENOENT") throw new Error(`dsh-codex-adapter: no Codex CLI login at ${path}`);
        throw error;
      }
      const credential = credentialFromCodexCli(parsed);
      await store.modify(OPENAI_CODEX_PROVIDER, async () => credential);
      return credential;
    },

    /**
     * Run the provider's own login flow and persist what it returns.
     * @param interaction - prompt/notify callbacks owned by the caller.
     * @param type - auth type to run; defaults to the subscription OAuth flow.
     * @returns the stored credential.
     */
    async login(interaction, type = "oauth") {
      return models.login(OPENAI_CODEX_PROVIDER, type, interaction);
    },

    /**
     * Forget the stored credential.
     */
    async logout() {
      await models.logout(OPENAI_CODEX_PROVIDER);
    }
  };
}
