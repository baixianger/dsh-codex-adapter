import assert from "node:assert/strict";
import test from "node:test";
import { createAccounts } from "../lib/accounts.js";
import { createPool } from "../lib/pool.js";
import { createSeamStore } from "../lib/credentials.js";
import { OPENAI_CODEX_PROVIDER as provider } from "../lib/index.js";

function grant(name, workspace = "shared") {
  const claims = { "https://api.openai.com/auth": { chatgpt_user_id: name }, email: `${name}@example.org` };
  return { type: "oauth", accountId: workspace, access: `test.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.test`, refresh: `fake-${name}`, expires: 10000 };
}
const a = grant("A");
const b = grant("B");

test("different emails with matching identity hints stay separate across login, remount and refresh", async () => {
  const { accounts, store } = fixture();
  const second = { ...a, email: "second@example.org", refresh: "second" };
  await accounts.verifySignIn(() => accounts.loginStore.modify(provider, () => second));
  const restored = createAccounts(store);
  const [first, other] = await restored.list();
  assert.notEqual(first.id, other.id);
  await restored.loginStore.modify(provider, () => ({ ...second, email: "SECOND@example.org", refresh: "new" }));
  assert.equal((await restored.list()).length, 2);
  assert.equal((await restored.forAccount(other.id).read(provider)).refresh, "new");
  await assert.rejects(restored.forAccount(first.id).modify(provider, () => second), /different account/);
  assert.deepEqual(await restored.forAccount(first.id).read(provider), a);
  await restored.forAccount(other.id).modify(provider, () => ({ type: "oauth", access: "opaque" }));
  assert.equal((await restored.list())[1].label, "SECOND@example.org");
});

test("two independent sign-ins expose both labels and primary status in a single settings read", async t => {
  const { accounts, store } = fixture(grant("A", "personal-A"));
  await accounts.verifySignIn(() => accounts.loginStore.modify(provider, () => grant("B", "personal-B")));
  let reads = 0;
  const pool = createPool(createAccounts({ read(key) { reads++; return store.read(key); } }), async () => ({}));
  t.after(() => pool.dispose());
  const snapshot = await pool.snapshot();
  assert.equal(reads, 1);
  assert.deepEqual(snapshot.accounts.map(row => [row.label, row.primary]), [["A@example.org", true], ["B@example.org", false]]);
});

test("browser authorization reports an external replacement rather than silent success", async () => {
  const { accounts, store } = fixture();
  await assert.rejects(accounts.verifySignIn(() => store.modify(provider, () => b)), /account list changed/);
});

test("readback detects storage stripping the backup account", async () => {
  let raw = a;
  const accounts = createAccounts({ read: async () => raw, async modify(_, fn) {
    const { _codexAccounts, ...onlyFirst } = await fn(raw);
    raw = onlyFirst;
  } });
  await assert.rejects(accounts.loginStore.modify(provider, () => b), /account list changed/);
});

test("adopting a legacy file never replaces a newer record created during the read", async () => {
  let record;
  const seam = createSeamStore(provider, { async read() { record = { kind: "grant", payload: b }; return a; } });
  seam.useCredentials({ async readRecord() { return record; }, async modifyRecord(_, fn) { return record = await fn(record) ?? record; } });
  await seam.store.modify(provider, current => { assert.deepEqual(current, b); });
  assert.deepEqual(await seam.store.read(provider), b);
});

// Model the late-mounted credential service plus its legacy file fallback.
function fixture(initial = a) {
  let file = initial;
  let record;
  const seam = createSeamStore(provider, {
    async read() { return file; },
    async delete() { file = undefined; }
  });
  seam.useCredentials({
    async readRecord() { return record; },
    async modifyRecord(key, fn) { return record = await fn(record) ?? record; },
    async deleteRecord() { record = undefined; }
  });
  return { accounts: createAccounts(seam.store), store: seam.store, file: () => file };
}

test("legacy login, two workspace members, and a second workspace survive re-login and remount", async () => {
  const { accounts, store } = fixture();
  const [first] = await accounts.list();
  assert.deepEqual(Object.keys(first), ["id", "label"]);
  assert.equal(first.label, "A@example.org");
  assert.deepEqual(await accounts.readSettings(), { mode: "priority", order: [first.id], cooldowns: {} });
  assert.deepEqual(await accounts.loginStore.modify(provider, () => b), b);
  await accounts.loginStore.modify(provider, () => grant("A", "other"));
  const renewed = { ...a, refresh: "updated" };
  await accounts.loginStore.modify(provider, () => renewed);
  const restored = createAccounts(store);
  const list = await restored.list();
  assert.equal(new Set(list.map(item => item.id)).size, 3);
  assert.deepEqual(list[0], first);
  assert.deepEqual(await restored.forAccount().read(provider), renewed);
  assert.deepEqual(await restored.forAccount(list[1].id).read(provider), b);
  assert.equal((await store.read(provider)).refresh, renewed.refresh);
  assert.equal(JSON.stringify(list).includes("fake-"), false);
});

test("concurrent rotations and settings updates never expose siblings or lose a change", async () => {
  const { accounts, store } = fixture();
  await accounts.loginStore.modify(provider, () => b);
  const [{ id: x }, { id: y }] = await accounts.list();
  const settings = { mode: "sticky", activeId: y, order: [y, x], cooldowns: { [x]: 500 } };
  await Promise.all([
    accounts.forAccount(x).modify(provider, current => {
      assert.deepEqual(current, a);
      return { ...current, refresh: "rotated-a" };
    }),
    accounts.updateSettings(() => settings),
    accounts.forAccount(y).modify(provider, current => {
      assert.deepEqual(current, b);
      return { ...current, refresh: "rotated-b" };
    })
  ]);
  assert.deepEqual(await createAccounts(store).readSettings(), settings);
  assert.deepEqual(await accounts.forAccount().read(provider), { ...b, refresh: "rotated-b" });
  assert.deepEqual(await accounts.forAccount(x).modify(provider, () => undefined), { ...a, refresh: "rotated-a" });
  assert.equal(JSON.stringify(await store.read(provider)).split("_codexAccounts").length, 2);
});

test("removal prunes settings, rejects stale refresh and clears the last file fallback", async () => {
  const { accounts, file, store } = fixture();
  await accounts.loginStore.modify(provider, () => b);
  const [{ id: x }, { id: y }] = await accounts.list();
  const stale = accounts.forAccount(x);
  await accounts.updateSettings(() => ({ mode: "manual", activeId: x, order: [x, x, "unknown"], cooldowns: { [x]: 10, [y]: 20 } }));
  await accounts.remove(x);
  assert.deepEqual(await accounts.readSettings(), { mode: "manual", order: [y], cooldowns: { [y]: 20 } });
  assert.deepEqual(await stale.list(), []);
  assert.equal(await stale.modify(provider, () => a), undefined);
  assert.equal(await stale.read(provider), undefined);
  assert.deepEqual(await accounts.loginStore.read(provider), b);
  await accounts.remove(y);
  assert.equal(file(), undefined);
  assert.equal(await store.read(provider), undefined);
  assert.deepEqual(await accounts.list(), []);
});

test("a cancelled write does not block a login queued behind final deletion", async () => {
  const { accounts } = fixture();
  const [first] = await accounts.list();
  await assert.rejects(accounts.loginStore.modify(provider, () => b, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.deepEqual(await accounts.list(), [first]);
  await Promise.all([accounts.remove(first.id), accounts.loginStore.modify(provider, () => b)]);
  assert.deepEqual(await accounts.loginStore.read(provider), b);
  assert.equal(await accounts.loginStore.read("another"), undefined);
  await assert.rejects(accounts.loginStore.modify("another", () => a), /provider/);
});
