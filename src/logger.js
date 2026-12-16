import pino from "pino";

export function createLogger(env, name = "app") {
  return pino({
    name,
    level: env.LOG_LEVEL,
    base: { service: `ai-website-chatbot-${name}` },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: ["password", "*.password", "token", "*.token", "headers.cookie"], censor: "[redacted]" },
  });
}
