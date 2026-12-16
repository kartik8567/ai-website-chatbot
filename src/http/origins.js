// Which browser origins may call the public widget API. The widget runs on other people's websites, so
// the allowlist comes from config: exact origins ("https://www.example.com") or subdomain wildcards
// ("*.example.com"). The app's own origin is always allowed; localhost is allowed outside production.

export function makeOriginCheck(env) {
  const own = new URL(env.PUBLIC_BASE_URL).origin;
  const rules = env.ALLOWED_ORIGINS;
  return function originAllowed(origin) {
    if (!origin) return false;
    let url;
    try {
      url = new URL(origin);
    } catch {
      return false;
    }
    if (url.origin === own) return true;
    if (env.NODE_ENV !== "production" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return true;
    return rules.some((rule) => {
      if (rule === "*") return true;
      if (rule.startsWith("*.")) return url.protocol === "https:" && url.hostname.endsWith(rule.slice(1));
      return url.origin === rule.replace(/\/$/, "");
    });
  };
}

/** CORS for the public API: reflect allowed origins, reject the rest with 403 like the original guard. */
export function publicCors(originAllowed) {
  return (req, res, next) => {
    const origin = req.get("origin");
    res.vary("Origin");
    if (!originAllowed(origin)) {
      if (req.method === "OPTIONS") return res.status(204).end();
      return res.status(403).json({ error: "Origin not allowed" });
    }
    res.set({
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "content-type, idempotency-key",
      "access-control-max-age": "86400",
    });
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  };
}
