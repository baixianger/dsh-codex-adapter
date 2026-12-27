/**
 * The harness credential seam for this route.
 *
 * Inside a harness, the Codex OAuth credential lives in one `ctx.credentials`
 * record addressed by the same key the harness's own pi-ai adapter uses, so a
 * sign-in has exactly one writer and the authorization seam can confirm the
 * commit. A composition without that service keeps the file store, which is what
 * the standalone CLI uses.
 * @module dsh-codex-adapter/credentials
 */
import { credentialKey, isCredentialKeySegment } from "@deepseek-ai/dsh-credentials";

// Keep the existing pi-ai record so upgrades never require a new login.
export const recordKeyFor = (providerId) => credentialKey("llm-pi-ai", providerId);

/** JSON-safe copy of a credential, as the record payload must be. */
function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Translate one stored record into the pi-ai credential it represents.
 * @param record - the record, or undefined while none is stored.
 * @returns the credential, or undefined.
 */
export function toPiCredential(record) {
  if (record === undefined) return undefined;
  if (record.kind === "api-key") {
    return {
      type: "api_key",
      ...record.key === undefined ? {} : { key: record.key },
      ...record.env === undefined ? {} : { env: { ...record.env } }
    };
  }
  return record.payload;
}

/**
 * Translate a pi-ai credential into the record to store. An OAuth credential
 * rides as an opaque grant payload, which is the union member meant for it.
 * @param credential - what a login or refresh produced.
 * @returns the record to commit.
 */
export function toRecord(credential) {
  if (credential.type === "api_key") {
    return {
      kind: "api-key",
      ...credential.key === undefined ? {} : { key: credential.key },
      ...credential.env === undefined ? {} : { env: { ...credential.env } }
    };
  }
  return { kind: "grant", payload: jsonSafe(credential) };
}

/**
 * A pi-ai `CredentialStore` over the harness credential records.
 * @param credentials - the live `ctx.credentials` service.
 * @param providerId - the route this store serves.
 * @returns the store to hand pi-ai's `createModels`.
 */
export function credentialStoreFrom(credentials, providerId) {
  const key = recordKeyFor(providerId);
  return {
    async read(readProvider) {
      if (readProvider !== providerId) return undefined;
      if (!isCredentialKeySegment(readProvider)) return undefined;
      return toPiCredential(await credentials.readRecord(key));
    },
    async list() {
      const stored = await credentials.listRecords();
      return stored
        .filter((entry) => String(entry.key) === String(key))
        .map((entry) => ({ providerId, type: entry.kind === "api-key" ? "api_key" : "oauth" }));
    },
    async modify(writeProvider, mutate, options = {}) {
      options.signal?.throwIfAborted();
      if (writeProvider !== providerId || !isCredentialKeySegment(writeProvider)) {
        throw new Error(`dsh-codex-adapter: provider id "${String(writeProvider)}" cannot address a stored credential record`);
      }
      const written = await credentials.modifyRecord(key, async (current) => {
        options.signal?.throwIfAborted();
        const next = await mutate(toPiCredential(current));
        options.signal?.throwIfAborted();
        return next === undefined ? undefined : toRecord(next);
      });
      return toPiCredential(written);
    },
    async delete(deleteProvider) {
      if (deleteProvider !== providerId) return;
      await credentials.deleteRecord(key);
    }
  };
}

/**
 * A store that follows whichever credential plane the composition mounted.
 *
 * The adapter is constructed once, so its store has to survive the seam
 * appearing later (an `isolate`d or late-mounted credentials provider) and
 * disappearing again. Reads answer "nothing stored" without a service; only
 * writes refuse, because a write with nowhere to land must not report success.
 *
 * A mounted record plane is authoritative, but it is not the only place a
 * credential can live: the CLI document written by `dsh-codex-adapter
 * login` / an offline Codex-CLI import sits beside it. Reads therefore fall
 * back to that document while the record is empty — otherwise a deployment
 * that has a perfectly good document on disk reports "signed out" for the model
 * route, the image tool, and web search at once. The first write adopts the
 * document into the record plane, so a refresh mutates the value actually in
 * use and every later write has one writer.
 * @param providerId - the route this store serves.
 * @param fileStore - the document store used when no credential service is mounted.
 * @returns a pi-ai store plus the setter that rebinds its credential plane.
 */
export function createSeamStore(providerId, fileStore) {
  const state = { credentials: undefined };
  const recordKey = recordKeyFor(providerId);
  const recordPlane = () => credentialStoreFrom(state.credentials, providerId);
  return {
    store: {
      async read(readProvider) {
        if (state.credentials === undefined) return fileStore.read(readProvider);
        const stored = await recordPlane().read(readProvider);
        return stored ?? fileStore.read(readProvider);
      },
      async list() {
        if (state.credentials === undefined) return fileStore.list();
        const stored = await recordPlane().list();
        return stored.length > 0 ? stored : fileStore.list();
      },
      async modify(writeProvider, mutate, options = {}) {
        options.signal?.throwIfAborted();
        if (state.credentials === undefined) return fileStore.modify(writeProvider, mutate, options);
        if (writeProvider === providerId && await state.credentials.readRecord(recordKey) === undefined) {
          const adopted = await fileStore.read(providerId);
          // A different writer may have populated the record during the file read.
          if (adopted !== undefined) await recordPlane().modify(providerId, async current => current === undefined ? adopted : undefined, options);
        }
        return recordPlane().modify(writeProvider, mutate, options);
      },
      async delete(deleteProvider) {
        if (state.credentials === undefined) return fileStore.delete(deleteProvider);
        await recordPlane().delete(deleteProvider);
        // Sign-out must clear the document reads fall back to, or the next
        // read would resurrect the credential it just removed.
        if (deleteProvider === providerId) await fileStore.delete(deleteProvider);
      }
    },
    useCredentials(credentials) {
      state.credentials = credentials;
    },
    get usingCredentials() {
      return state.credentials !== undefined;
    }
  };
}
