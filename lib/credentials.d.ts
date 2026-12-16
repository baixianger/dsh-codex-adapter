/** The harness credential seam for this route. */
import type { CodexOAuthCredential } from "./index.js";
export declare function recordKeyFor(providerId: string): import("@deepseek-ai/dsh-credentials").CredentialKey;

/** One stored record: an api-key record or an opaque grant payload. */
export type CodexCredentialRecord =
  | { kind: "api-key"; key?: string; env?: Readonly<Record<string, string>> }
  | { kind: "grant"; payload: unknown };

/** A pi-ai credential: an API key or an OAuth grant. */
export type CodexPiCredential =
  | { type: "api_key"; key?: string; env?: Readonly<Record<string, string>> }
  | CodexOAuthCredential;

/**
 * Translate one stored record into the pi-ai credential it represents.
 * @param record - the record, or undefined while none is stored.
 * @returns the credential, or undefined.
 */
export declare function toPiCredential(record: CodexCredentialRecord | undefined): CodexPiCredential | undefined;

/**
 * Translate a pi-ai credential into the record to store.
 * @param credential - what a login or refresh produced.
 * @returns the record to commit.
 */
export declare function toRecord(credential: CodexPiCredential): CodexCredentialRecord;

/** The subset of `ctx.credentials` this seam uses. */
export interface CodexCredentialHost {
  readRecord(key: unknown): Promise<CodexCredentialRecord | undefined>;
  listRecords(): Promise<ReadonlyArray<{ key: unknown; kind: string }>>;
  modifyRecord(
    key: unknown,
    mutate: (current: CodexCredentialRecord | undefined) => Promise<CodexCredentialRecord | undefined>
  ): Promise<CodexCredentialRecord | undefined>;
  deleteRecord(key: unknown): Promise<void>;
}

/** A pi-ai credential store. */
export interface CodexCredentialStoreLike {
  read(providerId: string): Promise<CodexPiCredential | undefined>;
  list(): Promise<ReadonlyArray<{ providerId: string; type: "oauth" | "api_key" }>>;
  modify(
    providerId: string,
    mutate: (current: CodexPiCredential | undefined) => Promise<CodexPiCredential | undefined>,
    options?: { signal?: AbortSignal }
  ): Promise<CodexPiCredential | undefined>;
  delete(providerId: string): Promise<void>;
}

/**
 * A pi-ai `CredentialStore` over the harness credential records.
 * @param credentials - the live `ctx.credentials` service.
 * @param providerId - the route this store serves.
 * @returns the store to hand pi-ai's `createModels`.
 */
export declare function credentialStoreFrom(credentials: CodexCredentialHost, providerId: string): CodexCredentialStoreLike;

/**
 * A store that follows whichever credential plane the composition mounted.
 * @param providerId - the route this store serves.
 * @param fileStore - the document store used when no credential service is mounted.
 * @returns a pi-ai store plus the setter that rebinds its credential plane.
 */
export declare function createSeamStore(providerId: string, fileStore: CodexCredentialStoreLike): {
  store: CodexCredentialStoreLike;
  useCredentials(credentials: CodexCredentialHost | undefined): void;
  readonly usingCredentials: boolean;
};
