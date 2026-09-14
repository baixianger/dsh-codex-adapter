/**
 * Tests for the Codex web search provider: endpoint and mode mapping, response
 * mapping, request shape, error codes, cancellation, live settings, and
 * registration.
 */

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { WebError } from "@deepseek-ai/dsh-web";
import {
  DEFAULT_SEARCH_CONTEXT_SIZE,
  DEFAULT_SEARCH_MAX_OUTPUT_TOKENS,
  DEFAULT_SEARCH_MODE,
  DEFAULT_SEARCH_MODEL,
  OPENAI_CODEX_SEARCH_PROVIDER,
  citeableUrl,
  createCodexSearchProvider,
  externalWebAccess,
  mapCodexSearchResponse,
  registerCodexSearchProvider,
  searchEndpoint
} from "../lib/search.js";

const BASE = "https://chatgpt.com/backend-api/codex";

/** A three-part token whose middle segment carries the given claims. */
function token(claims) {
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

/** An access token carrying a ChatGPT account id. */
const ACCESS = token({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_7" } });

/** A minimal fetch response double. */
function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** A provider with a recording transport. */
function providerWith(overrides = {}) {
  const seen = [];
  const provider = createCodexSearchProvider({
    baseUrl: BASE,
    resolveAccessToken: async () => ACCESS,
    requestFetch: async (url, init) => {
      seen.push({ url, init });
      return response(200, { output: "an answer", results: [] });
    },
    resolveRequestId: () => "request-1",
    ...overrides
  });
  return { provider, seen };
}

test("searchEndpoint joins the base URL and rejects an empty base", () => {
  assert.equal(searchEndpoint(BASE), `${BASE}/alpha/search`);
  assert.equal(searchEndpoint(`${BASE}/`), `${BASE}/alpha/search`);
  assert.throws(() => searchEndpoint(""), /base URL is empty/u);
});

test("externalWebAccess maps every mode and rejects an unknown one", () => {
  assert.equal(externalWebAccess("cached"), false);
  assert.equal(externalWebAccess("indexed"), "indexed");
  assert.equal(externalWebAccess("live"), true);
  assert.throws(() => externalWebAccess("turbo"), /unknown search mode/u);
});

test("citeableUrl keeps only absolute HTTP(S) URLs", () => {
  assert.equal(citeableUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(citeableUrl("http://example.com"), "http://example.com");
  assert.equal(citeableUrl("ftp://example.com"), undefined);
  assert.equal(citeableUrl("javascript:alert(1)"), undefined);
  assert.equal(citeableUrl("/relative"), undefined);
  assert.equal(citeableUrl(undefined), undefined);
});

test("mapCodexSearchResponse keeps text results, drops noise, and never claims truncation", () => {
  const mapped = mapCodexSearchResponse({
    output: "the answer",
    results: [
      { type: "text_result", url: "https://a.example/1", title: "A", snippet: "first" },
      { type: "text_result", url: "https://b.example/2" },
      { type: "text_result", url: "https://a.example/1", title: "duplicate" },
      { type: "image_result", url: "https://c.example/3" },
      { type: "text_result", url: "ftp://d.example/4" },
      { type: "text_result", url: "not a url" },
      "junk"
    ]
  });
  assert.deepEqual(mapped, {
    content: "the answer",
    sources: [
      { url: "https://a.example/1", title: "A", snippet: "first" },
      { url: "https://b.example/2" }
    ],
    truncated: false
  });

  assert.deepEqual(mapCodexSearchResponse({ output: "" }), { sources: [], truncated: false });
  assert.deepEqual(mapCodexSearchResponse({ output: "x", results: [] }), { content: "x", sources: [], truncated: false });
});

test("mapCodexSearchResponse fails loud on a malformed envelope", () => {
  for (const payload of [{}, { output: 42 }, null, []]) {
    assert.throws(() => mapCodexSearchResponse(payload), (error) => {
      assert.equal(error.code, "WEB_PROVIDER_ERROR");
      return true;
    });
  }
  assert.throws(() => mapCodexSearchResponse({ output: "x", results: "nope" }), (error) => {
    assert.equal(error.code, "WEB_PROVIDER_ERROR");
    return true;
  });
});

test("available() is a local configuration check", () => {
  const { provider } = providerWith();
  assert.equal(provider.id, OPENAI_CODEX_SEARCH_PROVIDER);
  assert.equal(provider.available(), true);
  assert.equal(providerWith({ model: "" }).provider.available(), false);
  assert.equal(providerWith({ maxOutputTokens: 0 }).provider.available(), false);
  assert.equal(providerWith({ maxOutputTokens: 1.5 }).provider.available(), false);
  assert.equal(providerWith({ enabled: false }).provider.available(), false);
});

test("search sends the standalone endpoint body and returns the mapped result", async () => {
  const { provider, seen } = providerWith({
    requestFetch: async (url, init) => {
      seen.push({ url, init });
      return response(200, { output: "answer", results: [{ type: "text_result", url: "https://a.example/1" }] });
    }
  });
  const result = await provider.search({ query: "what is cordis" });
  assert.deepEqual(result, { content: "answer", sources: [{ url: "https://a.example/1" }], truncated: false });
  assert.equal(seen[0].url, `${BASE}/alpha/search`);
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.redirect, "error");
  assert.equal(seen[0].init.headers.authorization.startsWith("Bearer "), true);
  assert.equal(seen[0].init.headers["chatgpt-account-id"], "acct_7");
  assert.equal(seen[0].init.headers.originator, "deepseek-harness");
  assert.deepEqual(JSON.parse(seen[0].init.body), {
    id: "request-1",
    model: DEFAULT_SEARCH_MODEL,
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "what is cordis" }] }],
    commands: { search_query: [{ q: "what is cordis" }] },
    settings: {
      search_context_size: DEFAULT_SEARCH_CONTEXT_SIZE,
      allowed_callers: ["direct"],
      external_web_access: false
    },
    max_output_tokens: DEFAULT_SEARCH_MAX_OUTPUT_TOKENS
  });
  assert.equal(DEFAULT_SEARCH_MODE, "cached");
});

test("search passes the configured mode, context size, and model", async () => {
  const { provider, seen } = providerWith({ mode: "live", contextSize: "high", model: "gpt-5.6-luna" });
  await provider.search({ query: "q" });
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.model, "gpt-5.6-luna");
  assert.equal(body.settings.external_web_access, true);
  assert.equal(body.settings.search_context_size, "high");
});

test("search reports sign-out, provider failures, and redaction", async () => {
  const signedOut = createCodexSearchProvider({ baseUrl: BASE, resolveAccessToken: async () => undefined, requestFetch: async () => response(200, {}) });
  await assert.rejects(() => signedOut.search({ query: "q" }), (error) => {
    assert.ok(error instanceof WebError);
    assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
    return true;
  });

  const unauthorized = providerWith({ requestFetch: async () => response(401, { error: { message: "token expired" } }) }).provider;
  await assert.rejects(() => unauthorized.search({ query: "q" }), (error) => {
    assert.equal(error.code, "WEB_PROVIDER_CREDENTIAL_MISSING");
    assert.match(error.message, /sign in again/u);
    return true;
  });

  const failed = providerWith({ requestFetch: async () => response(400, { error: { message: "bad query" } }) }).provider;
  await assert.rejects(() => failed.search({ query: "q" }), (error) => {
    assert.equal(error.code, "WEB_PROVIDER_ERROR");
    assert.match(error.message, /\(HTTP 400\): bad query/u);
    return true;
  });

  const secret = providerWith({
    requestFetch: async () => response(500, { message: "leak eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig end" })
  }).provider;
  await assert.rejects(() => secret.search({ query: "q" }), (error) => {
    assert.equal(/eyJhbGciOiJIUzI1NiJ9/u.test(error.message), false, "token material must be redacted");
    return true;
  });

  const unreadable = providerWith({ requestFetch: async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }) }).provider;
  await assert.rejects(() => unreadable.search({ query: "q" }), /unprocessable search response/u);

  const broken = providerWith({ requestFetch: async () => { throw new Error("socket closed"); } }).provider;
  await assert.rejects(() => broken.search({ query: "q" }), (error) => {
    assert.equal(error.code, "WEB_PROVIDER_ERROR");
    return true;
  });
});

test("search surfaces cancellation as WEB_ABORTED", async () => {
  const { provider } = providerWith();
  const aborted = new AbortController();
  aborted.abort(new Error("user cancelled"));
  await assert.rejects(() => provider.search({ query: "q" }, aborted.signal), (error) => {
    assert.equal(error.code, "WEB_ABORTED");
    return true;
  });

  const duringFetch = new AbortController();
  const racing = providerWith({
    requestFetch: async (_url, init) => {
      duringFetch.abort(new Error("cancelled mid-flight"));
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    }
  }).provider;
  await assert.rejects(() => racing.search({ query: "q" }, duringFetch.signal), (error) => {
    assert.equal(error.code, "WEB_ABORTED");
    return true;
  });
});

test("applySettings changes the next search without rebuilding the provider", async () => {
  const { provider, seen } = providerWith();
  provider.applySettings({ enabled: false });
  assert.equal(provider.available(), false);
  await assert.rejects(() => provider.search({ query: "q" }), /disabled in settings/u);

  provider.applySettings({ enabled: true, model: "gpt-6-astra", mode: "indexed" });
  assert.equal(provider.available(), true);
  await provider.search({ query: "q" });
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.model, "gpt-6-astra");
  assert.equal(body.settings.external_web_access, "indexed");
});

test("registerCodexSearchProvider waits for ctx.web", () => {
  const registered = [];
  const injected = [];
  const provider = providerWith().provider;
  const ctx = {
    inject(services, callback) {
      injected.push(services);
      callback({ web: { registerSearchProvider: (value) => (registered.push(value), () => undefined) } });
      return () => undefined;
    }
  };
  registerCodexSearchProvider(ctx, provider);
  assert.deepEqual(injected, [["web"]]);
  assert.deepEqual(registered.map((value) => value.id), [OPENAI_CODEX_SEARCH_PROVIDER]);
});
