import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { buildBaseOptions } from "@earendil-works/pi-ai/api/simple-options";

// ChatGPT sign-in, not the public API pricing table. Unknown models keep
// their normal tier until listed at https://learn.chatgpt.com/docs/pricing#speed-multipliers
const fastModels = new Set([
  "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"
]);

/** Scope Fast to one adapter's chat provider, leaving the shared SDK untouched. */
export function withFastMode(base, settings) {
  function useFast(model, options) {
    return settings.fastMode && options?.serviceTier == null && fastModels.has(model.id);
  }
  return {
    ...base,
    stream(model, context, options) {
      return base.stream(model, context, useFast(model, options) ? { ...options, serviceTier: "priority" } : options);
    },
    streamSimple(model, context, options) {
      // pi-ai's Codex streamSimple drops serviceTier. Keep its conversion but
      // pass the tier to stream, so SDK pricing and the wire request agree.
      if (!useFast(model, options) && options?.serviceTier == null) return base.streamSimple(model, context, options);
      const level = options?.reasoning ? clampThinkingLevel(model, options.reasoning) : "off";
      return base.stream(model, context, {
        ...buildBaseOptions(model, context, options, options?.apiKey),
        toolChoice: options?.toolChoice,
        reasoningEffort: level !== "off" ? level : model.reasoning ? "none" : undefined,
        serviceTier: options?.serviceTier ?? "priority"
      });
    }
  };
}
