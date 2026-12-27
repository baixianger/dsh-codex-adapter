/**
 * Codex image generation and reference-image editing.
 *
 * The ChatGPT Codex subscription backend serves `gpt-image-2` at two fixed
 * JSON endpoints under the same base URL the model route uses:
 *
 * - `POST /images/generations` — text prompt only.
 * - `POST /images/edits` — prompt plus one to five `{ image_url }` data URLs.
 *
 * Both accept the OAuth access token the credential store already refreshes,
 * so an image request never needs a second sign-in: the token, not the API
 * key, is the authorisation. The generated PNG is stored through
 * `ctx.attachments` and returned as an image content block, which is what the
 * transcript renders.
 *
 * @module dsh-codex-adapter/images
 */

import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { writeWorkspaceBytes } from "./binary-fs.js";
import { defineTool } from "@deepseek-ai/dsh-tools";

/** Stable Codex-compatible tool name. */
export const IMAGEGEN_TOOL_NAME = "imagegen";

/** Image model served by the ChatGPT Codex subscription endpoints. */
export const OPENAI_CODEX_IMAGE_MODEL = "gpt-image-2";

/** Generation endpoint path appended to the configured Codex base URL. */
export const IMAGE_GENERATIONS_PATH = "/images/generations";

/** Reference-image edit endpoint path appended to the configured Codex base URL. */
export const IMAGE_EDITS_PATH = "/images/edits";

/** Reference-image ceiling accepted by the Codex image endpoints. */
export const MAX_REFERENCE_IMAGES = 5;

/** Upper bound for one decoded PNG, so a bad response cannot exhaust memory. */
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

/** Media types accepted for reference images. */
const REFERENCE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/**
 * Join the configured base URL with an image endpoint path.
 * @param baseUrl - Codex backend base URL.
 * @param editing - whether the edit endpoint is required.
 * @returns the absolute endpoint URL.
 */
export function imageEndpoint(baseUrl, editing) {
  const base = String(baseUrl ?? "").replace(/\/+$/u, "");
  if (base.length === 0) throw new Error("dsh-codex-adapter: the Codex base URL is empty");
  return `${base}${editing ? IMAGE_EDITS_PATH : IMAGE_GENERATIONS_PATH}`;
}

/**
 * Read the ChatGPT account id the image endpoints expect.
 *
 * The header is an optimisation, not an authorisation: a token whose claims
 * cannot be read still authorises the request, so this returns `undefined`
 * instead of failing.
 * @param access - OAuth access token.
 * @returns the account id, or `undefined` when the token carries no usable claim.
 */
export function accountIdFromAccessToken(access) {
  try {
    const parts = String(access).split(".");
    if (parts.length !== 3) return undefined;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const auth = claims?.["https://api.openai.com/auth"];
    const accountId = auth?.["chatgpt_account_id"];
    return typeof accountId === "string" && accountId.length > 0 ? accountId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sniff a supported image media type from its leading bytes.
 * @param data - image bytes.
 * @returns the media type, or `undefined` when the bytes are not an image.
 */
export function imageMediaType(data) {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 6) {
    const signature = String.fromCharCode(...data.subarray(0, 6));
    if (signature === "GIF87a" || signature === "GIF89a") return "image/gif";
  }
  if (data.length >= 12 && String.fromCharCode(...data.subarray(0, 4)) === "RIFF" && String.fromCharCode(...data.subarray(8, 12)) === "WEBP") {
    return "image/webp";
  }
  return undefined;
}

/**
 * Build the workspace-relative name used when the caller gives no `output_path`.
 * @param now - clock reading.
 * @param id - unique suffix source.
 * @returns a unique PNG file name.
 */
export function defaultImageOutputPath(now = new Date(), id = randomUUID()) {
  return `generated-${now.toISOString().replace(/\.\d{3}Z$/u, "Z").replaceAll(":", "-")}-${id.slice(0, 8)}.png`;
}

/**
 * Validate and normalise raw tool arguments.
 * @param raw - arguments as the model produced them.
 * @returns the normalised arguments.
 */
export function parseImagegenArgs(raw) {
  if (typeof raw !== "object" || raw === null) throw new Error("imagegen arguments must be an object");
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  if (prompt.length === 0) throw new Error("imagegen prompt must not be empty");
  const paths = raw.referenced_image_paths ?? [];
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string")) {
    throw new Error("referenced_image_paths must be an array of paths");
  }
  if (paths.length > MAX_REFERENCE_IMAGES) throw new Error(`referenced_image_paths must contain at most ${MAX_REFERENCE_IMAGES} paths`);
  const count = raw.num_last_images_to_include;
  if (count !== undefined) {
    if (!Number.isInteger(count) || count < 1 || count > MAX_REFERENCE_IMAGES) {
      throw new Error(`num_last_images_to_include must be an integer between 1 and ${MAX_REFERENCE_IMAGES}`);
    }
  }
  if (paths.length > 0 && count !== undefined) {
    throw new Error("provide only one of referenced_image_paths or num_last_images_to_include");
  }
  const outputPath = raw.output_path;
  if (outputPath !== undefined && (typeof outputPath !== "string" || outputPath.trim().length === 0)) {
    throw new Error("output_path must not be empty");
  }
  return {
    prompt,
    ...(paths.length === 0 ? {} : { referenced_image_paths: paths }),
    ...(count === undefined ? {} : { num_last_images_to_include: count }),
    ...(outputPath === undefined ? {} : { output_path: outputPath })
  };
}

/** Extract the provider's message from an error payload, with token material removed. */
function providerMessage(value) {
  if (typeof value !== "object" || value === null) return undefined;
  const error = value.error;
  const message = typeof error === "string"
    ? error
    : typeof error?.message === "string"
      ? error.message
      : typeof value.message === "string"
        ? value.message
        : undefined;
  return message?.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[REDACTED]").slice(0, 1000);
}

/** Accept base64 with or without padding, rejecting anything else. */
function decodeBase64Image(encoded) {
  const trimmed = encoded.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(trimmed)) throw new Error("OpenAI Codex returned malformed base64 image data");
  const data = Buffer.from(trimmed, "base64");
  if (data.length === 0) throw new Error("OpenAI Codex returned an empty image payload");
  if (data.length > MAX_IMAGE_BYTES) throw new Error(`OpenAI Codex returned an image larger than ${MAX_IMAGE_BYTES} bytes`);
  return data;
}

/**
 * Build the OAuth-backed client for the two fixed Codex image endpoints.
 * @param options - base URL, credential resolver, and transport.
 * @returns a client exposing `generate`.
 */
export function createCodexImageClient(options) {
  const { baseUrl } = options;
  const requestFetch = options.requestFetch ?? globalThis.fetch;
  const resolveModel = () => {
    const configured = typeof options.model === "function" ? options.model() : options.model;
    return typeof configured === "string" && configured.length > 0 ? configured : OPENAI_CODEX_IMAGE_MODEL;
  };
  return {
    /** Image model this client would request right now. */
    get model() {
      return resolveModel();
    },
    /**
     * Generate a new image, or edit the supplied reference images.
     * @param prompt - the generation or edit instruction.
     * @param images - reference images as `data:` URLs; empty means generation.
     * @param signal - cancellation for the credential lookup and the request.
     * @returns the decoded PNG bytes.
     */
    async generate(prompt, images, signal) {
      signal?.throwIfAborted();
      const access = await options.resolveAccessToken(signal);
      if (typeof access !== "string" || access.length === 0) {
        throw new Error('OpenAI Codex image generation is signed out; run "dsh-codex-adapter login"');
      }
      const editing = images.length > 0;
      const body = {
        ...(editing ? { images: images.map((image_url) => ({ image_url })) } : {}),
        prompt,
        background: "auto",
        model: resolveModel(),
        quality: "auto",
        size: "auto"
      };
      const headers = {
        authorization: `Bearer ${access}`,
        "content-type": "application/json",
        accept: "application/json",
        originator: "deepseek-harness"
      };
      const accountId = accountIdFromAccessToken(access);
      if (accountId !== undefined) headers["chatgpt-account-id"] = accountId;
      let response;
      try {
        response = await requestFetch(imageEndpoint(baseUrl, editing), {
          method: "POST",
          redirect: "error",
          headers,
          body: JSON.stringify(body),
          signal
        });
      } catch (error) {
        signal?.throwIfAborted();
        throw new Error("OpenAI Codex image request failed", { cause: error });
      }
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        throw new Error(`OpenAI Codex returned an unprocessable image response (HTTP ${response.status})`, { cause: error });
      }
      if (response.ok !== true) {
        const detail = providerMessage(payload);
        const base = detail === undefined
          ? `OpenAI Codex image request failed (HTTP ${response.status})`
          : `OpenAI Codex image request failed (HTTP ${response.status}): ${detail}`;
        throw new Error(response.status === 401 || response.status === 403
          ? `${base}; sign in again with "dsh-codex-adapter login"`
          : base);
      }
      const first = payload?.data?.[0];
      if (typeof first?.b64_json !== "string" || first.b64_json.length === 0) {
        throw new Error("OpenAI Codex returned an image response without base64 image data");
      }
      const data = decodeBase64Image(first.b64_json);
      const mediaType = imageMediaType(data);
      if (mediaType !== "image/png") throw new Error("OpenAI Codex image response was not a PNG");
      return data;
    }
  };
}

/** Collect image attachment references from a content block list. */
function collectImageRefs(content, output) {
  for (const block of content ?? []) {
    if (block?.type === "image" && block.attachment !== undefined) output.push(block.attachment);
    else if (block?.type === "tool-result") collectImageRefs(block.content, output);
  }
}

/**
 * Read the most recent conversation images, oldest first.
 * @param exec - the running tool execution.
 * @param count - how many images the model asked for.
 * @returns attachment references in chronological order.
 */
function recentImageRefs(exec, count) {
  const session = exec.agent?.session;
  if (session === undefined) throw new Error("conversation image references are unavailable outside an agent session");
  const refs = [];
  for (const message of session.deriveMessages()) collectImageRefs(message.content, refs);
  const recent = refs.slice(-count);
  if (recent.length !== count) {
    throw new Error(`requested the last ${count} conversation images, but only ${recent.length} were available`);
  }
  return recent;
}

/**
 * Load conversation images as `data:` URLs.
 * @param ctx - tool context carrying the attachment service.
 * @param exec - the running tool execution.
 * @param count - how many recent images to include.
 * @returns the images as `data:` URLs in chronological order.
 */
async function conversationImages(ctx, exec, count) {
  const refs = recentImageRefs(exec, count);
  const images = [];
  for (const ref of refs) {
    const stored = await ctx.attachments.readImage(ref, exec.signal);
    images.push(`data:${stored.ref.mediaType};base64,${Buffer.from(stored.data).toString("base64")}`);
  }
  return images;
}

/**
 * Load workspace files as `data:` URLs.
 * @param ctx - tool context carrying the filesystem and attachment services.
 * @param exec - the running tool execution.
 * @param paths - caller-supplied paths, relative to the session workspace.
 * @returns the images as `data:` URLs in path order.
 */
async function workspaceImages(ctx, exec, paths) {
  const cwd = exec.agent?.session.header.cwd;
  const maxBytes = Math.min(ctx.attachments.imageLimits.maxImageBytes, ctx.attachments.imageLimits.maxMessageImageBytes);
  const images = [];
  for (const path of paths) {
    if (path.trim().length === 0) throw new Error("referenced_image_paths must not contain an empty path");
    const target = await ctx.fs.resolve(path, {
      ...(cwd === undefined ? {} : { cwd }),
      signal: exec.signal
    });
    const info = await ctx.fs.stat(target, exec.signal);
    if (info === undefined) throw new Error(`referenced image does not exist: ${path}`);
    if (info.type !== "file") throw new Error(`referenced image is not a regular file: ${path}`);
    const data = await ctx.fs.readBytes(target, exec.signal, maxBytes);
    const mediaType = imageMediaType(data);
    if (mediaType === undefined || !REFERENCE_MEDIA_TYPES.includes(mediaType)) {
      throw new Error(`referenced image is not PNG, JPEG, WebP, or GIF: ${path}`);
    }
    await ctx.attachments.validateImage({
      data,
      mediaType,
      name: target.displayPath.split("/").pop() ?? "reference"
    });
    ctx.emit("fs/observed", target, { kind: "present", version: info.version }, exec);
    images.push(`data:${mediaType};base64,${Buffer.from(data).toString("base64")}`);
  }
  return images;
}

/**
 * Save the PNG into the active workspace when the runtime offers a governed
 * binary write. Harness 0.1.5 filesystems expose text writes only, so the
 * caller reports this through `writeError` instead of failing the tool.
 * @param ctx - tool context carrying the filesystem service.
 * @param exec - the running tool execution.
 * @param requestedPath - the caller's `output_path`, or a generated name.
 * @param data - the PNG bytes.
 * @returns the written path and whether it was created or updated.
 */
async function writeImageFile(ctx, exec, requestedPath, data, stage) {
  const writer = ctx.fs;
  const cwd = exec.agent?.session.header.cwd;
  const target = await writer.resolve(requestedPath, {
    ...(cwd === undefined ? {} : { cwd }),
    signal: exec.signal
  });
  const intent = await ctx.waterfall("fs/write-intent", target, exec, () => undefined);
  const outcome = await writeWorkspaceBytes(ctx, exec, target, data, intent);
  ctx.emit("fs/observed", target, { kind: "present", version: outcome.version }, exec);
  if (stage && !exec.signal?.aborted) {
    // A missing presentation service must not turn a successful write into an
    // output_error. Never derive paths from the prompt or transcript markup.
    try { await stage(target, outcome.version); } catch { /* attachment remains available */ }
  }
  return { path: target.displayPath, operation: outcome.operation };
}

/**
 * Render one imagegen result into transcript content.
 * @param value - the tool's structured output.
 * @returns a text block describing the image, then the image itself.
 */
export function imagegenContent(value) {
  const detail = `<image>${value.image.mediaType}, ${value.image.width}x${value.image.height} px, ${value.image.bytes} bytes</image>`;
  const file = value.file === undefined
    ? value.writeError === undefined
      ? ""
      : `\n<output_error>${value.writeError}</output_error>`
    : `\n<output_path operation="${value.file.operation}">${value.file.path}</output_path>`;
  return [{ type: "text", text: `${detail}${file}` }, { type: "image", attachment: value.image }];
}

/**
 * Build the `imagegen` tool definition.
 * @param ctx - tool context carrying the filesystem and attachment services.
 * @param options - image client, live settings, and the base URL in use.
 * @returns the tool definition to register on `ctx.tools`.
 */
export function createImagegenTool(ctx, options, stage) {
  const client = options.client;
  return defineTool({
    name: IMAGEGEN_TOOL_NAME,
    description: "Generate or edit an image with gpt-image-2 through the active ChatGPT Codex credential. Omit both reference fields for a new image. Use referenced_image_paths for workspace files, or num_last_images_to_include for attached, viewed, or previously generated conversation images. Multiple references keep path/chronological order, so name them Image 1, Image 2, and so on in the prompt. The result is always returned as an image attachment; output_path additionally saves the PNG when the runtime permits it.",
    parameters: {
      prompt: {
        type: "string",
        required: true,
        description: "Complete generation or edit instruction. For multiple references, name each input by its Image N order."
      },
      referenced_image_paths: {
        type: "array",
        items: { type: "string" },
        description: `Up to ${MAX_REFERENCE_IMAGES} workspace image paths, in Image 1..N order.`
      },
      num_last_images_to_include: {
        type: "integer",
        description: `Use the most recent 1-${MAX_REFERENCE_IMAGES} conversation images, preserving chronological order. Do not combine with referenced_image_paths.`
      },
      output_path: {
        type: "string",
        description: "Optional workspace path for the generated PNG. Omit it to try a unique generated-<timestamp>-<id>.png name. Existing files remain subject to filesystem write-intent policy."
      }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          prompt: { type: "string", required: true },
          model: { type: "string", required: true },
          image: {
            type: "object",
            required: true,
            additionalProperties: false,
            properties: {
              attachmentId: { type: "string", required: true },
              mediaType: { type: "string", required: true, enum: ["image/png"] },
              bytes: { type: "integer", required: true },
              width: { type: "integer", required: true },
              height: { type: "integer", required: true },
              name: { type: "string" }
            }
          },
          file: {
            type: "object",
            additionalProperties: false,
            properties: {
              path: { type: "string", required: true },
              operation: { type: "string", required: true, enum: ["create", "update"] }
            }
          },
          writeError: { type: "string" }
        }
      },
      render: (_args, value) => imagegenContent(value)
    },
    isConcurrencySafe: (args) => args.output_path === undefined,
    async execute(rawArgs, exec) {
      const args = parseImagegenArgs(rawArgs);
      const settings = options.settings();
      if (settings.enabled === false) throw new Error("imagegen is disabled in the dsh-codex-adapter settings");
      const stageFile = stage?.(exec);
      const images = args.referenced_image_paths !== undefined
        ? await workspaceImages(ctx, exec, args.referenced_image_paths)
        : args.num_last_images_to_include !== undefined
          ? await conversationImages(ctx, exec, args.num_last_images_to_include)
          : [];
      const data = await client.generate(args.prompt, images, exec.signal);
      exec.signal?.throwIfAborted();
      const ref = await ctx.attachments.saveImage({ data, mediaType: "image/png", name: "generated.png" });
      exec.signal?.throwIfAborted();
      const value = {
        prompt: args.prompt,
        model: client.model,
        image: {
          attachmentId: ref.attachmentId,
          mediaType: "image/png",
          bytes: ref.bytes,
          width: ref.width,
          height: ref.height,
          ...(ref.name === undefined ? {} : { name: ref.name })
        }
      };
      try {
        value.file = await writeImageFile(ctx, exec, args.output_path ?? defaultImageOutputPath(), data, stageFile);
      } catch (error) {
        exec.signal?.throwIfAborted();
        const detail = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
        value.writeError = `the generated image was not saved to the workspace: ${detail}`;
      }
      exec.signal?.throwIfAborted();
      return value;
    },
    presentCall: (args) => ({
      card: "generic",
      title: args.output_path === undefined ? "Generate image" : `Generate image ${args.output_path}`,
      kind: args.output_path === undefined ? "execute" : "edit",
      ...(args.output_path === undefined ? {} : { locations: [{ path: args.output_path }] })
    }),
    presentResult: (args, result) => ({
      card: "generic",
      title: result.isError ? "Image generation failed" : "Generated image",
      content: result.content
    })
  });
}

/**
 * Register `imagegen` on the tool registry.
 *
 * The tool is registered once `tools`, `fs`, and `attachments` are all present;
 * the returned disposer belongs to the caller's effect, so stopping the plugin
 * removes the tool again.
 * @param ctx - plugin context.
 * @param options - image client, live settings, and base URL.
 * @returns the registration disposer.
 */
export function registerImagegenTool(ctx, options) {
  return ctx.inject(["tools", "fs", "attachments"], (toolCtx) => {
    const stage = imageDeliveries(toolCtx);
    return toolCtx.tools.register(createImagegenTool(toolCtx, options, stage));
  });
}

// Match dsh-tool-present's two-phase protocol: resolve a governed regular file,
// then publish only at the authoritative tools/result commit. No model message.
function imageDeliveries(ctx) {
  if (!ctx.on || !ctx.fs?.processPath || !ctx.fs.lstat || !ctx.fs.stat) return;
  const pending = new WeakMap();
  const published = new WeakMap();
  const boundary = session => {
    try { return ctx.get('agents')?.turnBoundaryOf(session); } catch { return undefined; }
  };
  ctx.on('tools/result', (exec, result) => {
    const item = pending.get(exec);
    pending.delete(exec);
    if (!item || result.isError || exec.signal?.aborted) return;
    const {session, turn, start, path} = item;
    const current = boundary(session);
    if (current?.openTurnStartSeq !== start || current.lastTurn !== turn || exec.agent?.session !== session) return;
    let seen = published.get(session);
    if (seen?.start !== start) published.set(session, seen = {start, paths:new Set()});
    if (seen.paths.has(path)) return;
    session.append('deliverables/presented', {turn, callId:exec.callId, files:[{path}]});
    seen.paths.add(path);
  });
  return exec => {
    const session = exec.agent?.session;
    if (!session?.append || !exec.callId || exec.parent) return;
    const current = boundary(session);
    if (current?.openTurnStartSeq == null || !Number.isSafeInteger(current.lastTurn) || current.lastTurn < 1) return;
    const {lastTurn:turn, openTurnStartSeq:start} = current;
    return async (target, version) => {
      if (version == null) return;
      const path = ctx.fs.processPath(target);
      if (!isAbsolute(path)) return;
      const entry = await ctx.fs.lstat(path, {cwd:session.header.cwd}, exec.signal);
      if (entry?.type !== 'file') return;
      const info = await ctx.fs.stat(target, exec.signal);
      if (info?.type !== 'file' || info.version !== version) return;
      pending.set(exec, {session, turn, start, path});
    };
  };
}
