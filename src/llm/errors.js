// Provider-neutral LLM errors, so the chat service never depends on one SDK's error classes.
export class LlmError extends Error {
  /** @param {"rate_limit"|"auth"|"api"|"aborted"} kind */
  constructor(kind, message, { status, cause } = {}) {
    super(message, { cause });
    this.kind = kind;
    this.status = status;
  }
}
