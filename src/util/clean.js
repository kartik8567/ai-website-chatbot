// Input normalisers shared by the public endpoints (same rules as the original functions).

export function cleanString(v, max) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** A same-site path such as "/courses/x?ref=y", or "/" if it doesn't look like one. */
export function cleanPage(page) {
  const p = String(page || "");
  return /^\/[\w\-./?=&%]*$/.test(p) ? p.slice(0, 200) : "/";
}

/** Random browser id or link code: letters, digits, _ and - only. */
export function cleanId(v) {
  const s = String(v ?? "");
  return /^[A-Za-z0-9_-]{4,40}$/.test(s) ? s : "";
}

export function cleanSession(v) {
  const s = String(v ?? "");
  return /^[\w-]{6,64}$/.test(s) ? s : "";
}

/** E.164-ish "+91 9876543210" as the widget sends it. */
export const INTL_PHONE = /^\+\d{1,4}[\s\d]{6,16}$/;

export function cleanContact(raw) {
  const name = cleanString(raw?.name, 80);
  const phone = cleanString(raw?.phone, 30);
  return name.length >= 2 && INTL_PHONE.test(phone) ? { name, phone } : null;
}

export function deviceOf(userAgent = "") {
  return /mobile|android|iphone/i.test(userAgent) ? "mobile" : "desktop";
}
