import { createHash, randomUUID } from "node:crypto";
import { accountLabel, jwtClaims } from "./auth.js";
import { OPENAI_CODEX_PROVIDER as provider } from "./index.js";

// A workspace can have many members. Claims are identity hints for matching a
// login, never authorization. Persist the id so token rotation cannot change it.
function identity(credential) {
  const access = jwtClaims(credential.access);
  const auth = access?.["https://api.openai.com/auth"];
  const workspace = credential.accountId || auth?.chatgpt_account_id;
  const user = auth?.chatgpt_user_id || auth?.user_id || access?.sub || jwtClaims(credential.idToken)?.sub
    || accountLabel(credential)?.toLowerCase();
  if (!workspace && !user) return undefined;
  return createHash("sha256").update(JSON.stringify([workspace, user])).digest("hex").slice(0, 32);
}

// Never hand a grant containing the other accounts to pi-ai (even on refresh).
function clean({ _codexAccounts, ...credential }) {
  return credential;
}

function settingsFor(entries, settings = {}) {
  const ids = entries.map(({ id }) => id);
  const order = [...new Set([...(settings.order ?? []), ...ids])].filter(id => ids.includes(id));
  return {
    order,
    mode: ["sticky", "manual"].includes(settings.mode) ? settings.mode : "priority",
    cooldowns: Object.fromEntries(Object.entries(settings.cooldowns ?? {}).filter(([id, until]) => ids.includes(id) && Number.isFinite(until))),
    ...(ids.includes(settings.activeId) ? { activeId: settings.activeId } : {})
  };
}

function unpack(raw) {
  const pool = raw?._codexAccounts;
  const entries = raw?.type === "oauth" ? [
    { id: pool?.id ?? identity(raw) ?? "legacy", credential: clean(raw) },
    ...(pool?.others ?? []).map(({ id, credential }) => ({ id, credential: clean(credential) }))
  ] : [];
  return { entries, settings: settingsFor(entries, pool?.settings) };
}

function pack({ entries, settings }) {
  const [first, ...others] = entries;
  return {
    ...first.credential,
    _codexAccounts: { id: first.id, others, settings: settingsFor(entries, settings) }
  };
}

/** Present isolated pi-ai stores over one backward-compatible OAuth grant. */
export function createAccounts(store) {
  const read = async () => unpack(await store.read(provider));
  // modify(undefined) means no change in pi-ai. Serialize the final delete
  // with writes too, so another login cannot slip between modify and delete.
  let tail = Promise.resolve();
  function write(change, options = {}) {
    const task = tail.then(async () => {
      let erase = false;
      await store.modify(provider, async raw => {
        const state = unpack(raw);
        if (!await change(state)) return undefined;
        erase = !state.entries.length;
        return erase ? undefined : pack(state);
      }, options);
      if (erase) await store.delete(provider, options);
    });
    tail = task.catch(() => {});
    return task;
  }

  function remove(id, options) {
    return write(({ entries, settings }) => {
      const index = entries.findIndex(entry => entry.id === (id ?? settings.order[0]));
      if (index < 0) return false;
      entries.splice(index, 1);
      return true;
    }, options);
  }

  function view(id, login = false) {
    const select = ({ entries, settings }) => entries.find(entry => entry.id === (id ?? settings.order[0]));
    return {
      filename: store.filename,
      async read(key) {
        if (key === provider) return select(await read())?.credential;
      },
      async list() {
        return select(await read()) ? [{ providerId: provider, type: "oauth" }] : [];
      },
      async modify(key, mutate, options) {
        if (key !== provider) throw new Error("Unexpected Codex credential provider");
        let result;
        await write(async state => {
          const current = select(state);
          if (!current && id !== undefined) return false; // removed during refresh
          result = current?.credential;
          const next = await mutate(result);
          if (next === undefined) return false;
          if (next.type !== "oauth") throw new Error("Expected a Codex OAuth credential");
          result = clean(next);
          const candidate = identity(result);
          const target = login ? state.entries.find(entry => entry.id === candidate) : current;
          if (target) target.credential = result;
          else state.entries.push({ id: candidate ?? randomUUID(), credential: result });
          return true;
        }, options);
        return result;
      },
      async delete(key, options) {
        if (key === provider) await remove(id, options);
      }
    };
  }

  return {
    async list() {
      const { entries } = await read();
      return entries.map(({ id, credential }) => ({ id, label: accountLabel(credential) ?? `Codex ${id.slice(0, 6)}` }));
    },
    loginStore: view(undefined, true),
    forAccount: id => view(id),
    remove,
    async readSettings() { return (await read()).settings; },
    async updateSettings(fn) {
      let result;
      await write(state => {
        result = state.settings = settingsFor(state.entries, fn(state.settings));
        return state.entries.length > 0;
      });
      return result;
    }
  };
}
