// Claude through the official Anthropic SDK. Used when ANTHROPIC_API_KEY is set (or LLM_PROVIDER=anthropic).
// The system prompt is cached (cache_control), so the per-request context rides in a mid-conversation system
// message after the history, exactly as in the original function.

import Anthropic from "@anthropic-ai/sdk";
import { LlmError } from "./errors.js";

export class AnthropicProvider {
  constructor({ apiKey, model, effort = "low", maxTokens = 2048, logger }) {
    this.name = `anthropic:${model}`;
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 });
    this.model = model;
    this.effort = effort;
    this.maxTokens = maxTokens;
    this.logger = logger;
  }

  stream({ system, messages, tools, signal }) {
    const stream = this.client.messages.stream(
      {
        model: this.model,
        max_tokens: this.maxTokens,
        output_config: { effort: this.effort },
        tools,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages,
      },
      { signal },
    );
    const mapError = (err) => {
      if (err instanceof LlmError) return err;
      if (err instanceof Anthropic.APIUserAbortError || signal?.aborted) return new LlmError("aborted", "request aborted", { cause: err });
      if (err instanceof Anthropic.RateLimitError) return new LlmError("rate_limit", err.message, { status: 429, cause: err });
      if (err instanceof Anthropic.AuthenticationError) return new LlmError("auth", "authentication failed", { status: 401, cause: err });
      if (err instanceof Anthropic.APIError) return new LlmError("api", err.message, { status: err.status, cause: err });
      return err;
    };
    return {
      events: (async function* () {
        try {
          for await (const event of stream) {
            if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
              yield { type: "text", text: event.delta.text };
            }
          }
        } catch (err) {
          throw mapError(err);
        }
      })(),
      final: async () => {
        try {
          const msg = await stream.finalMessage();
          return { stop_reason: msg.stop_reason, content: msg.content, usage: msg.usage };
        } catch (err) {
          throw mapError(err);
        }
      },
    };
  }
}
