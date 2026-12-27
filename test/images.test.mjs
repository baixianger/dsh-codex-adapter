/**
 * Tests for the Codex image module: endpoint construction, credential
 * projection, request bodies, response handling, argument validation, and the
 * tool's delivery and file-write behaviour.
 */

import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  IMAGEGEN_TOOL_NAME,
  MAX_REFERENCE_IMAGES,
  OPENAI_CODEX_IMAGE_MODEL,
  accountIdFromAccessToken,
  createCodexImageClient,
  createImagegenTool,
  defaultImageOutputPath,
  imageEndpoint,
  imageMediaType,
  parseImagegenArgs,
  registerImagegenTool
} from "../lib/images.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);
const BASE = "https://chatgpt.com/backend-api/codex";

/** A three-part token whose middle segment carries the given claims. */
function token(claims) {
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

/** A minimal fetch response double. */
function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("imageEndpoint joins the base URL and rejects an empty base", () => {
  assert.equal(imageEndpoint(BASE, false), `${BASE}/images/generations`);
  assert.equal(imageEndpoint(`${BASE}/`, true), `${BASE}/images/edits`);
  assert.throws(() => imageEndpoint("", false), /base URL is empty/u);
});

test("accountIdFromAccessToken reads the ChatGPT claim and tolerates junk", () => {
  assert.equal(accountIdFromAccessToken(token({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_1" } })), "acct_1");
  assert.equal(accountIdFromAccessToken(token({})), undefined);
  assert.equal(accountIdFromAccessToken("not-a-jwt"), undefined);
  assert.equal(accountIdFromAccessToken(""), undefined);
});

test("imageMediaType sniffs the four accepted container signatures", () => {
  assert.equal(imageMediaType(PNG), "image/png");
  assert.equal(imageMediaType(Buffer.from([0xff, 0xd8, 0xff, 0x00])), "image/jpeg");
  assert.equal(imageMediaType(Buffer.from("GIF89a")), "image/gif");
  assert.equal(imageMediaType(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])), "image/webp");
  assert.equal(imageMediaType(Buffer.from("plain text")), undefined);
});

test("defaultImageOutputPath is unique and PNG-named", () => {
  const path = defaultImageOutputPath(new Date("2026-01-02T03:04:05.678Z"), "abcdefgh-1234");
  assert.equal(path, "generated-2026-01-02T03-04-05Z-abcdefgh.png");
  assert.notEqual(defaultImageOutputPath(), defaultImageOutputPath());
});

test("parseImagegenArgs validates references and normalises whitespace", () => {
  assert.deepEqual(parseImagegenArgs({ prompt: "  a cube  " }), { prompt: "a cube" });
  assert.deepEqual(
    parseImagegenArgs({ prompt: "p", referenced_image_paths: ["a.png"], output_path: "out.png" }),
    { prompt: "p", referenced_image_paths: ["a.png"], output_path: "out.png" }
  );
  assert.deepEqual(parseImagegenArgs({ prompt: "p", num_last_images_to_include: 2 }), { prompt: "p", num_last_images_to_include: 2 });
  assert.throws(() => parseImagegenArgs({ prompt: "   " }), /must not be empty/u);
  assert.throws(() => parseImagegenArgs(null), /must be an object/u);
  assert.throws(() => parseImagegenArgs({ prompt: "p", referenced_image_paths: "a.png" }), /array of paths/u);
  assert.throws(() => parseImagegenArgs({ prompt: "p", referenced_image_paths: Array(MAX_REFERENCE_IMAGES + 1).fill("a.png") }), /at most 5/u);
  assert.throws(() => parseImagegenArgs({ prompt: "p", num_last_images_to_include: 0 }), /between 1 and 5/u);
  assert.throws(() => parseImagegenArgs({ prompt: "p", num_last_images_to_include: 1.5 }), /between 1 and 5/u);
  assert.throws(
    () => parseImagegenArgs({ prompt: "p", referenced_image_paths: ["a.png"], num_last_images_to_include: 1 }),
    /only one of/u
  );
  assert.throws(() => parseImagegenArgs({ prompt: "p", output_path: " " }), /output_path must not be empty/u);
});

test("generate sends a generation request with the account header", async () => {
  const seen = [];
  const client = createCodexImageClient({
    baseUrl: BASE,
    resolveAccessToken: async () => token({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_9" } }),
    requestFetch: async (url, init) => {
      seen.push({ url, init });
      return response(200, { data: [{ b64_json: PNG.toString("base64") }] });
    }
  });
  const data = await client.generate("a cube", []);
  assert.deepEqual(data, PNG);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${BASE}/images/generations`);
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.redirect, "error");
  assert.equal(seen[0].init.headers.authorization.startsWith("Bearer "), true);
  assert.equal(seen[0].init.headers["chatgpt-account-id"], "acct_9");
  assert.equal(seen[0].init.headers.originator, "deepseek-harness");
  const body = JSON.parse(seen[0].init.body);
  assert.deepEqual(body, { prompt: "a cube", background: "auto", model: OPENAI_CODEX_IMAGE_MODEL, quality: "auto", size: "auto" });
});

test("generate switches to the edit endpoint and sends reference images", async () => {
  const seen = [];
  const client = createCodexImageClient({
    baseUrl: BASE,
    model: () => "gpt-image-2-preview",
    resolveAccessToken: async () => "opaque-token",
    requestFetch: async (url, init) => {
      seen.push({ url, init });
      return response(200, { data: [{ b64_json: PNG.toString("base64") }] });
    }
  });
  assert.equal(client.model, "gpt-image-2-preview");
  await client.generate("make it blue", ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"]);
  assert.equal(seen[0].url, `${BASE}/images/edits`);
  // An unreadable token still authorises, so no account header is sent.
  assert.equal("chatgpt-account-id" in seen[0].init.headers, false);
  const body = JSON.parse(seen[0].init.body);
  assert.deepEqual(body.images, [{ image_url: "data:image/png;base64,AAAA" }, { image_url: "data:image/png;base64,BBBB" }]);
  assert.equal(body.model, "gpt-image-2-preview");
});

test("generate reports sign-out, provider errors, and bad payloads", async () => {
  const signedOut = createCodexImageClient({ baseUrl: BASE, resolveAccessToken: async () => undefined, requestFetch: async () => response(200, {}) });
  await assert.rejects(() => signedOut.generate("p", []), /signed out/u);

  const unauthorized = createCodexImageClient({
    baseUrl: BASE,
    resolveAccessToken: async () => "t",
    requestFetch: async () => response(401, { error: { message: "token expired" } })
  });
  await assert.rejects(() => unauthorized.generate("p", []), /\(HTTP 401\): token expired; sign in again with/u);

  const failed = createCodexImageClient({
    baseUrl: BASE,
    resolveAccessToken: async () => "t",
    requestFetch: async () => response(400, { error: { message: "Missing required parameter: 'prompt'." } })
  });
  await assert.rejects(() => failed.generate("p", []), /\(HTTP 400\): Missing required parameter/u);

  const secret = createCodexImageClient({
    baseUrl: BASE,
    resolveAccessToken: async () => "t",
    requestFetch: async () => response(500, { message: "bad eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig here" })
  });
  await assert.rejects(() => secret.generate("p", []), (error) => {
    assert.equal(/eyJhbGciOiJIUzI1NiJ9/u.test(error.message), false, "token material must be redacted");
    return true;
  });

  const noData = createCodexImageClient({ baseUrl: BASE, resolveAccessToken: async () => "t", requestFetch: async () => response(200, { data: [] }) });
  await assert.rejects(() => noData.generate("p", []), /without base64 image data/u);

  const malformed = createCodexImageClient({
    baseUrl: BASE,
    resolveAccessToken: async () => "t",
    requestFetch: async () => response(200, { data: [{ b64_json: "not base64 !!" }] })
  });
  await assert.rejects(() => malformed.generate("p", []), /malformed base64/u);

  const notPng = createCodexImageClient({
    baseUrl: BASE,
    resolveAccessToken: async () => "t",
    requestFetch: async () => response(200, { data: [{ b64_json: Buffer.from("GIF89a-data").toString("base64") }] })
  });
  await assert.rejects(() => notPng.generate("p", []), /was not a PNG/u);
});

test("generate fails loudly on transport errors and honours cancellation", async () => {
  const broken = createCodexImageClient({
    baseUrl: BASE,
    resolveAccessToken: async () => "t",
    requestFetch: async () => {
      throw new Error("socket closed");
    }
  });
  await assert.rejects(() => broken.generate("p", []), /image request failed/u);

  const aborted = new AbortController();
  aborted.abort(new Error("cancelled by caller"));
  const client = createCodexImageClient({ baseUrl: BASE, resolveAccessToken: async () => "t", requestFetch: async () => response(200, {}) });
  await assert.rejects(() => client.generate("p", [], aborted.signal), /cancelled by caller/u);
});

/** A context double carrying the services `imagegen` touches. */
function fakeCtx(options = {}) {
  const calls = { saved: [], observed: [], waterfall: [], resolve: [] };
  const ctx = {
    calls,
    fs: {
      async resolve(path, opts) {
        calls.resolve.push({ path, opts });
        return { displayPath: path, url: `file:///work/${path}` };
      },
      fileUrl(target) { return `test:///work/${target.displayPath}`; },
      async stat() {
        return options.referenceBytes === undefined ? undefined : { type: "file", version: "v1" };
      },
      async readBytes() {
        if (options.referenceBytes === undefined) throw new Error("readBytes is not expected in these tests");
        return options.referenceBytes;
      },
      ...(options.writeBytes === undefined ? {} : { writeBytes: options.writeBytes })
    },
    attachments: {
      imageLimits: { maxImageBytes: 9_000_000, maxMessageImageBytes: 9_000_000 },
      async validateImage() {},
      async saveImage(input) {
        calls.saved.push(input);
        return { attachmentId: "attachment-1", mediaType: input.mediaType, bytes: input.data.length, width: 1254, height: 1254, name: input.name };
      },
      async readImage(ref) {
        if (options.conversationImages === undefined) throw new Error("readImage is not expected in these tests");
        return { ref: { mediaType: "image/png" }, data: PNG, attachmentId: ref.attachmentId };
      }
    },
    async waterfall(name, target, exec, fallback) {
      calls.waterfall.push(name);
      return fallback();
    },
    emit(name, target, info) {
      calls.observed.push({ name, path: target.displayPath, info });
    },
    get() {
      return options.sandboxPolicy;
    }
  };
  return ctx;
}

/** An execution double for the tool path. */
function fakeExec(options = {}) {
  return {
    signal: new AbortController().signal,
    agent: { session: { header: { cwd: "/work" }, deriveMessages: () => options.messages ?? [] } }
  };
}

/** A client double that records the images it was asked to edit. */
function stubClient(data = PNG) {
  const calls = [];
  return {
    calls,
    model: OPENAI_CODEX_IMAGE_MODEL,
    async generate(prompt, images, signal) {
      calls.push({ prompt, images, signal });
      return data;
    }
  };
}

test("imagegen delivers the image as an attachment and reports the missing binary write", async () => {
  const ctx = fakeCtx();
  const client = stubClient();
  const tool = createImagegenTool(ctx, { client, settings: () => ({ enabled: true, model: OPENAI_CODEX_IMAGE_MODEL }) });
  assert.equal(tool.name, IMAGEGEN_TOOL_NAME);
  const value = await tool.execute({ prompt: "a cube" }, fakeExec());
  assert.equal(value.model, OPENAI_CODEX_IMAGE_MODEL);
  assert.deepEqual(value.image, { attachmentId: "attachment-1", mediaType: "image/png", bytes: PNG.length, width: 1254, height: 1254, name: "generated.png" });
  assert.equal(value.file, undefined);
  assert.match(value.writeError, /filesystem cannot save binary output/u);
  assert.equal(ctx.calls.saved.length, 1);
  const content = tool.output.render({ prompt: "a cube" }, value);
  assert.equal(content[0].type, "text");
  assert.match(content[0].text, /image\/png, 1254x1254 px/u);
  assert.deepEqual(content[1], { type: "image", attachment: value.image });
});

test("imagegen saves the PNG when the filesystem offers a binary write", async () => {
  const writes = [];
  const ctx = fakeCtx({
    sandboxPolicy: { resolve: () => ({ mode: "workspace-write" }) },
    writeBytes: async (target, data, intent, signal, policy) => {
      writes.push({ path: target.displayPath, bytes: data.length, intent, policy });
      return { operation: "create", version: "v1", bytes: data.length };
    }
  });
  const tool = createImagegenTool(ctx, { client: stubClient(), settings: () => ({ enabled: true, model: OPENAI_CODEX_IMAGE_MODEL }) });
  const value = await tool.execute({ prompt: "a cube", output_path: "art/cube.png" }, fakeExec());
  assert.deepEqual(value.file, { path: "art/cube.png", operation: "create" });
  assert.equal(value.writeError, undefined);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].bytes, PNG.length);
  assert.deepEqual(writes[0].policy, { mode: "workspace-write" });
  assert.deepEqual(ctx.calls.waterfall, ["fs/write-intent"]);
  assert.equal(ctx.calls.observed.length, 1);
  assert.equal(ctx.calls.observed[0].info.version, "v1");
});

test("imagegen forwards workspace reference images as data URLs", async () => {
  const client = stubClient();
  const ctx = fakeCtx({ referenceBytes: PNG });
  const tool = createImagegenTool(ctx, { client, settings: () => ({ enabled: true, model: OPENAI_CODEX_IMAGE_MODEL }) });
  await tool.execute({ prompt: "make it blue", referenced_image_paths: ["in.png"] }, fakeExec());
  assert.equal(client.calls.length, 1);
  assert.deepEqual(client.calls[0].images, [`data:image/png;base64,${PNG.toString("base64")}`]);
  assert.equal(ctx.calls.observed.length, 1);
  assert.equal(ctx.calls.observed[0].name, "fs/observed");
});

test("imagegen collects conversation images in chronological order", async () => {
  const client = stubClient();
  const ctx = fakeCtx({ conversationImages: true });
  const messages = [
    { content: [{ type: "text", text: "hello" }, { type: "image", attachment: { attachmentId: "a" } }] },
    { content: [{ type: "tool-result", content: [{ type: "image", attachment: { attachmentId: "b" } }] }] }
  ];
  const tool = createImagegenTool(ctx, { client, settings: () => ({ enabled: true, model: OPENAI_CODEX_IMAGE_MODEL }) });
  await tool.execute({ prompt: "combine them", num_last_images_to_include: 2 }, fakeExec({ messages }));
  const dataUrl = `data:image/png;base64,${PNG.toString("base64")}`;
  assert.deepEqual(client.calls[0].images, [dataUrl, dataUrl]);

  await assert.rejects(
    () => tool.execute({ prompt: "combine them", num_last_images_to_include: 3 }, fakeExec({ messages })),
    /only 2 were available/u
  );
});

test("imagegen refuses while disabled and validates arguments", async () => {
  const disabled = createImagegenTool(fakeCtx(), { client: stubClient(), settings: () => ({ enabled: false, model: OPENAI_CODEX_IMAGE_MODEL }) });
  await assert.rejects(() => disabled.execute({ prompt: "a cube" }, fakeExec()), /disabled/u);
  await assert.rejects(() => disabled.execute({ prompt: "" }, fakeExec()), /must not be empty/u);
});

test("registerImagegenTool waits for tools, fs, and attachments", () => {
  const registered = [];
  const injected = [];
  const toolCtx = { tools: { register: (definition) => (registered.push(definition), () => undefined) } };
  const ctx = {
    inject(services, callback) {
      injected.push(services);
      callback(toolCtx);
      return () => undefined;
    }
  };
  registerImagegenTool(ctx, { client: stubClient(), settings: () => ({ enabled: true, model: OPENAI_CODEX_IMAGE_MODEL }) });
  assert.deepEqual(injected, [["tools", "fs", "attachments"]]);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, IMAGEGEN_TOOL_NAME);
});

test('only committed regular image writes reach native deliverables, once per path and turn', async () => {
  const events = [];
  const session = {header:{cwd:'/work'},append:(type,data)=>events.push({type,data})};
  const boundary = {openTurnStartSeq:7,lastTurn:2};
  let tool, commit, version='v1', type='file';
  const ctx = fakeCtx({writeBytes:async()=>({operation:'create',version:'v1',bytes:PNG.length})});
  Object.assign(ctx.fs,{processPath:t=>'/work/'+t.displayPath,lstat:async()=>({type}),stat:async()=>({version,type})});
  Object.assign(ctx,{
    get:key=>key==='agents'?{turnBoundaryOf:()=>boundary}:undefined,
    on:(name,fn)=>{assert.equal(name,'tools/result');commit=fn;},
    tools:{register:def=>{tool=def;}},inject:(_,fn)=>fn(ctx)
  });
  registerImagegenTool(ctx,{client:stubClient(),settings:()=>({})});
  const run=async(callId,path='out.png',extra={})=>{
    const exec={...fakeExec(),agent:{session},callId,...extra};
    const value=await tool.execute({prompt:'private fixture',output_path:path},exec);
    assert.equal(tool.output.render({},value).length,2);
    return exec;
  };
  const a=await run('a');assert.deepEqual(events,[]);
  commit(a,{isError:false});commit(a,{isError:false});commit(await run('b'),{isError:false});
  assert.deepEqual(events,[{type:'deliverables/presented',data:{turn:2,callId:'a',files:[{path:'/work/out.png'}]}}]);
  commit(await run('c','failed.png'),{isError:true});
  const abort=new AbortController();const interrupted=await run('d','interrupted.png',{signal:abort.signal});
  abort.abort();commit(interrupted,{isError:false});
  type='symlink';commit(await run('e','link.png'),{isError:false});type='file';
  version='v2';commit(await run('f','changed.png'),{isError:false});version='v1';
  commit(await run('g','nested.png',{parent:{}}),{isError:false});
  const stale=await run('h','late.png');boundary.openTurnStartSeq=80;boundary.lastTurn=3;
  commit(stale,{isError:false});assert.equal(events.length,1);
  commit(await run('i'),{isError:false});assert.equal(events[1].data.turn,3);
  delete ctx.fs.writeBytes;commit(await run('j','unsaved.png'),{isError:false});assert.equal(events.length,2);
});
