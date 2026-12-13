// Step 16 (SECURITY.md R10): scrubs a string before it goes into a log line.
//
// Most of our log fields are codes and IDs we chose. The risky ones are error
// messages from libraries: a driver or network error can quote a connection
// string ("postgresql://user:password@host/db"), an auth header, or a value.
// Every error message that reaches a log goes through redact() first, so a
// secret shape is replaced before it is written anywhere.
//
// It is a safety net, not a licence: still log codes and IDs, not values.

const RULES: [RegExp, string][] = [
  // Connection strings with a user and password (postgres, mysql, redis...).
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@]+@[^\s'"]+/gi, "<connection-string>"],
  // Authorization headers and bearer tokens.
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <token>"],
  // JSON Web Tokens (three base64url parts).
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "<jwt>"],
  // Known secret prefixes: Standard Webhooks, Neon, Stripe and similar.
  [/\b(whsec|npg|sk_live|sk_test|rk_live|rk_test|pk_live|pk_test)_[A-Za-z0-9+/=_-]{6,}/g, "<$1-secret>"],
  // key=value pairs whose key says secret.
  [/\b(password|passwd|pwd|secret|token|api[_-]?key)\s*[=:]\s*[^\s,;&'"]+/gi, "$1=<redacted>"],
  // Email addresses: personal data, not needed to debug.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>"],
  // Long runs that look like keys (base64 or hex, 32+ characters).
  [/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "<long-value>"],
];

const MAX = 300;

export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out.length > MAX ? `${out.slice(0, MAX)}…` : out;
}

// The message of anything thrown, redacted.
export function redactedMessage(err: unknown): string {
  if (err instanceof Error) return redact(err.message);
  if (typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string") {
    return redact((err as { message: string }).message);
  }
  return typeof err === "string" ? redact(err) : "unknown error";
}
