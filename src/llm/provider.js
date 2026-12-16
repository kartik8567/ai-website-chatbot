// The LLM interface the chat service talks to. A provider has one method:
//
//   stream({ system, messages, tools, signal }) -> { events, final }
//     events: AsyncIterable<{ type: "text", text: string }>   text deltas as they arrive
//     final():  Promise<{ stop_reason, content, usage }>       the complete assistant message
//
// Messages, content blocks and tool definitions use the Anthropic Messages API shapes, so the real provider
// is a thin adapter and the mock can be swapped in for development, tests, evals and load tests.

import { AnthropicProvider } from "./anthropic.js";
import { MockProvider } from "./mock.js";

export { LlmError } from "./errors.js";

export function createProvider(env, logger) {
  if (env.LLM_PROVIDER === "anthropic") {
    return new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL, effort: env.ANTHROPIC_EFFORT, logger });
  }
  return new MockProvider({ delayMs: env.NODE_ENV === "test" ? 0 : env.MOCK_LLM_DELAY_MS });
}
