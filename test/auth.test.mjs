import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CodexCredentialStore } from "../lib/index.js";
import { codexCliAuthPath, createCodexAuth, credentialFromCodexCli } from "../lib/auth.js";

/** Build an unsigned JWT whose payload carries the given claims. */
function jwt(claims) {
  return `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

const cliDocument = {
  OPENAI_API_KEY: null,
  auth_mode: "chatgpt",
  last_refresh: "2026-09-01T00:00:00Z",
  tokens: {
    access_token: jwt({ exp: 4_102_444_800 }),
    refresh_token: "cli-refresh-token",
    id_token: jwt({ email: "person@example.com" }),
    account_id: "account-123"
  }
};

async function tempStore() {
  const directory = await mkdtemp(join(tmpdir(), "dsh-codex-adapter-auth-"));
  return { directory, store: new CodexCredentialStore(join(directory, ".openai-codex-auth.json")) };
}

test("the CLI document maps onto one OAuth credential", () => {
  const credential = credentialFromCodexCli(cliDocument, 1_000);
  assert.equal(credential.type, "oauth");
  assert.equal(credential.access, cliDocument.tokens.access_token);
  assert.equal(credential.refresh, "cli-refresh-token");
  assert.equal(credential.expires, 4_102_444_800_000, "expiry comes from the access token claim");
  assert.equal(credential.accountId, "account-123");
  assert.equal(credential.email, "person@example.com");
});

test("an unreadable access token falls back to a bounded lifetime", () => {
  const credential = credentialFromCodexCli({ tokens: { access_token: "opaque", refresh_token: "r" } }, 1_000);
  assert.equal(credential.expires, 1_000 + 3_600_000);
  assert.equal(credential.accountId, undefined);
});

test("a CLI document without usable tokens is refused", () => {
  assert.throws(() => credentialFromCodexCli({}, 1), /no tokens object/);
  assert.throws(() => credentialFromCodexCli({ tokens: { refresh_token: "r" } }, 1), /no access token/);
  assert.throws(() => credentialFromCodexCli({ tokens: { access_token: "a" } }, 1), /no refresh token/);
});

test("codexCliAuthPath follows CODEX_HOME", () => {
  assert.equal(codexCliAuthPath({ CODEX_HOME: "/tmp/codex-home" }), "/tmp/codex-home/auth.json");
  assert.match(codexCliAuthPath({}), /\.codex\/auth\.json$/);
});

test("import stores the CLI login in this adapter's document", async () => {
  const { directory, store } = await tempStore();
  const source = join(directory, "cli-auth.json");
  await writeFile(source, JSON.stringify(cliDocument), "utf8");
  const auth = createCodexAuth({ store, env: { CODEX_HOME: directory } });

  assert.deepEqual(await auth.status(1), { authenticated: false, document: store.filename });

  const credential = await auth.importFrom(source);
  assert.equal(credential.email, "person@example.com");
  const stored = JSON.parse(await readFile(store.filename, "utf8"));
  assert.equal(stored.version, 1);
  assert.equal(stored.credential.refresh, "cli-refresh-token");
  assert.equal((await stat(store.filename)).mode & 0o777, 0o600);

  const status = await auth.status(1);
  assert.equal(status.authenticated, true);
  assert.equal(status.expired, false);
  assert.equal(status.account, "person@example.com");
  assert.equal(status.hasRefreshToken, true);

  await assert.rejects(() => auth.importFrom(join(directory, "missing.json")), /no Codex CLI login/);
});

test("status reports an expired credential without hiding it", async () => {
  const { store } = await tempStore();
  await store.modify("openai-codex", async () => ({
    type: "oauth",
    access: "a",
    refresh: "r",
    expires: 5_000
  }));
  const auth = createCodexAuth({ store });
  const status = await auth.status(10_000);
  assert.equal(status.authenticated, true);
  assert.equal(status.expired, true);
  assert.equal(status.account, null);
});

test("login forwards the interaction and logout clears the document", async () => {
  const { store } = await tempStore();
  const calls = [];
  const issued = { type: "oauth", access: "a", refresh: "r", expires: 9_999_999_999_999 };
  const auth = createCodexAuth({
    store,
    models: {
      async login(provider, type, interaction) {
        calls.push({ provider, type, interaction });
        interaction.notify({ type: "auth_url", url: "https://example.test/authorize" });
        const code = await interaction.prompt({ type: "manual_code", message: "Paste the code" });
        return { ...issued, access: `access-${code}` };
      },
      async logout(provider) {
        calls.push({ provider, logout: true });
        await store.delete();
      }
    }
  });

  const seen = [];
  const credential = await auth.login({
    notify(event) { seen.push(event.type); },
    async prompt() { return "1234"; }
  });
  assert.equal(credential.access, "access-1234");
  assert.deepEqual(seen, ["auth_url"]);
  assert.equal(calls[0].provider, "openai-codex");
  assert.equal(calls[0].type, "oauth");

  await auth.logout();
  assert.equal(calls[1].logout, true);
  assert.equal((await auth.status()).authenticated, false);
});

test("status uses the generic credential store and extracts display-only account claims", async () => {
  const credential = { type: "oauth", access: jwt({ "https://api.openai.com/profile": { email: "oauth@example.test" } }), refresh: "private-refresh", expires: 4_102_444_800_000, accountId: "account-uuid" };
  const store = { read: async (provider) => { assert.equal(provider, "openai-codex"); return credential; } };
  const auth = createCodexAuth({ store, models: {} });
  const status = await auth.status();
  assert.equal(status.account, "oauth@example.test");
  assert.equal(status.authenticated, true);
  assert.equal(status.document, undefined, "a credential-record store has no document path to report");
  assert.doesNotMatch(JSON.stringify(status), /private-refresh|signature|account-uuid/);
});

test("only a file-backed store reports its credential document path", async () => {
  const credential = { type: "oauth", access: jwt({}), refresh: "refresh", expires: 4_102_444_800_000 };
  const { store } = await tempStore();
  await store.modify("openai-codex", async () => credential);
  const auth = createCodexAuth({ store, models: {} });
  const status = await auth.status();
  assert.equal(status.document, store.filename);
  assert.doesNotMatch(JSON.stringify(status), /refresh/);
});
