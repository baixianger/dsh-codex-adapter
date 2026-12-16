import assert from "node:assert/strict";
import test from "node:test";
import { credentialKey } from "@deepseek-ai/dsh-credentials";
const recordKeyFor = (provider) => credentialKey("llm-pi-ai", provider);
import { createSeamStore, credentialStoreFrom, toPiCredential, toRecord } from "../lib/credentials.js";

const oauth = { type: "oauth", access: "a", refresh: "r", expires: 5_000, email: "person@example.com" };

/** A stand-in for ctx.credentials: one record per key, modifyRecord as the only write path. */
function fakeCredentials(initial = undefined) {
  const records = new Map();
  const key = String(recordKeyFor("openai-codex"));
  if (initial !== undefined) records.set(key, initial);
  return {
    records,
    async readRecord(readKey) { return records.get(String(readKey)); },
    async listRecords() { return [...records].map(([recordKey, record]) => ({ key: recordKey, kind: record.kind })); },
    async modifyRecord(writeKey, mutate) {
      const next = await mutate(records.get(String(writeKey)));
      if (next === undefined) return records.get(String(writeKey));
      records.set(String(writeKey), next);
      return next;
    },
    async deleteRecord(deleteKey) { records.delete(String(deleteKey)); }
  };
}

test("an OAuth credential rides as an opaque grant record", () => {
  const record = toRecord(oauth);
  assert.equal(record.kind, "grant");
  assert.deepEqual(record.payload, oauth);
  assert.notEqual(record.payload, oauth, "the payload is a detached copy");
  assert.deepEqual(toPiCredential(record), oauth);
});

test("an api-key credential maps onto the api-key record member", () => {
  const record = toRecord({ type: "api_key", key: "secret", env: { AWS_PROFILE: "dev" } });
  assert.deepEqual(record, { kind: "api-key", key: "secret", env: { AWS_PROFILE: "dev" } });
  assert.deepEqual(toPiCredential(record), { type: "api_key", key: "secret", env: { AWS_PROFILE: "dev" } });
  assert.equal(toPiCredential(undefined), undefined);
});

test("the record store addresses this route's key and round-trips a refresh", async () => {
  const credentials = fakeCredentials();
  const store = credentialStoreFrom(credentials, "openai-codex");

  assert.equal(await store.read("openai-codex"), undefined);
  const written = await store.modify("openai-codex", async () => oauth);
  assert.deepEqual(written, oauth);
  assert.deepEqual(await store.read("openai-codex"), oauth);
  assert.deepEqual(await store.list(), [{ providerId: "openai-codex", type: "oauth" }]);

  const refreshed = await store.modify("openai-codex", async (current) => ({ ...current, access: "rotated" }));
  assert.equal(refreshed.access, "rotated");
  assert.equal(credentials.records.get(String(recordKeyFor("openai-codex"))).kind, "grant");

  await store.delete("openai-codex");
  assert.equal(await store.read("openai-codex"), undefined);
});

test("the record store ignores other routes rather than writing them", async () => {
  const store = credentialStoreFrom(fakeCredentials(), "openai-codex");
  assert.equal(await store.read("other-route"), undefined);
  await assert.rejects(() => store.modify("other-route", async () => oauth), /cannot address a stored credential record/);
});

test("the seam store follows whichever credential plane is mounted", async () => {
  const calls = [];
  const fileStore = {
    async read() { calls.push("file:read"); return oauth; },
    async list() { calls.push("file:list"); return [{ providerId: "openai-codex", type: "oauth" }]; },
    async modify(_id, fn) { calls.push("file:modify"); return fn(oauth); },
    async delete() { calls.push("file:delete"); }
  };
  const seam = createSeamStore("openai-codex", fileStore);

  assert.equal(seam.usingCredentials, false);
  assert.deepEqual(await seam.store.read("openai-codex"), oauth);
  assert.deepEqual(calls, ["file:read"]);

  const credentials = fakeCredentials(toRecord(oauth));
  seam.useCredentials(credentials);
  assert.equal(seam.usingCredentials, true);
  assert.deepEqual(await seam.store.read("openai-codex"), oauth);
  assert.deepEqual(calls, ["file:read"], "the file store is not consulted once the seam is mounted");
  assert.deepEqual(await seam.store.list(), [{ providerId: "openai-codex", type: "oauth" }]);
  assert.equal((await seam.store.modify("openai-codex", async (current) => ({ ...current, access: "seam" }))).access, "seam");
});

test("a mounted record plane still reads the document while no record exists", async () => {
  const calls = [];
  const fileStore = {
    async read() { calls.push("file:read"); return oauth; },
    async list() { calls.push("file:list"); return [{ providerId: "openai-codex", type: "oauth" }]; },
    async modify(_id, fn) { calls.push("file:modify"); return fn(oauth); },
    async delete() { calls.push("file:delete"); }
  };
  const seam = createSeamStore("openai-codex", fileStore);
  seam.useCredentials(fakeCredentials());

  // The record plane is mounted and empty: a credential document on disk is
  // still the credential in use, not "signed out".
  assert.deepEqual(await seam.store.read("openai-codex"), oauth);
  assert.deepEqual(calls, ["file:read"]);
  assert.deepEqual(await seam.store.list(), [{ providerId: "openai-codex", type: "oauth" }]);
  assert.deepEqual(calls, ["file:read", "file:list"]);

  // Once a record exists, it wins and the document is left alone.
  const credentials = fakeCredentials(toRecord({ ...oauth, access: "record" }));
  seam.useCredentials(credentials);
  assert.equal((await seam.store.read("openai-codex")).access, "record");
  assert.deepEqual(await seam.store.list(), [{ providerId: "openai-codex", type: "oauth" }]);
  assert.deepEqual(calls, ["file:read", "file:list"], "a populated record plane never consults the document");
});

test("the first write adopts the document into the record plane", async () => {
  const credentials = fakeCredentials();
  const fileStore = {
    async read() { return oauth; },
    async list() { return []; },
    async modify(_id, fn) { return fn(oauth); },
    async delete() {}
  };
  const seam = createSeamStore("openai-codex", fileStore);
  seam.useCredentials(credentials);

  // A refresh arrives while the credential still lives in the document: the
  // mutation must see the current value, and the result lands in the record.
  const refreshed = await seam.store.modify("openai-codex", async (current) => ({ ...current, access: "rotated" }));
  assert.equal(refreshed.access, "rotated");
  assert.equal(credentials.records.get(String(recordKeyFor("openai-codex"))).payload.access, "rotated");
  assert.equal((await seam.store.read("openai-codex")).access, "rotated");
});

test("sign-out clears the document reads fall back to", async () => {
  const deleted = [];
  const fileStore = {
    async read() { return oauth; },
    async list() { return []; },
    async modify(_id, fn) { return fn(oauth); },
    async delete(id) { deleted.push(id); }
  };
  const credentials = fakeCredentials();
  const seam = createSeamStore("openai-codex", fileStore);
  seam.useCredentials(credentials);

  assert.deepEqual(await seam.store.read("openai-codex"), oauth);
  await seam.store.delete("openai-codex");
  assert.deepEqual(deleted, ["openai-codex"], "the fallback document is cleared too");
  assert.equal(await seam.store.read("openai-codex"), oauth, "the double still answers; the real document is gone");
});
