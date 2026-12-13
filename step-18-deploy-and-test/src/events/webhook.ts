// Webhook delivery for the Events extension: the URL check, the signature, the
// endpoint verification and the POST itself.
//
// WHY WE CHECK THE URL OURSELVES
// A webhook URL is chosen by the client, so it is attacker-controlled input
// that makes OUR Worker send a request: the classic server-side request
// forgery (SSRF). The Worker has global_fetch_strictly_public on, which keeps
// fetch() on the public internet, but the step says not to rely on the
// platform alone: a setting can be changed, and the check also has to give the
// client a clear error. So every URL passes checkWebhookUrl at subscribe time
// AND again before every POST (DNS can change between the two: "DNS rebinding").
//
// The rules (step 15 README, prompt 4; the extension's "Security model"):
//   - https only, on the default port, with no user name or password in it;
//   - a real public host name: no IP literal in a private, loopback,
//     link-local, carrier-grade NAT, documentation or multicast range, no
//     localhost, no single-label or .local/.internal/.home.arpa names;
//   - the name must resolve (DNS over HTTPS), and EVERY address it resolves to
//     must be public;
//   - redirects are never followed: fetch uses redirect: "manual", and a 3xx is
//     a failed delivery, because a redirect could point anywhere, including a
//     private address the first check never saw.

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

// How a host name becomes addresses. The default asks Cloudflare's public
// DNS-over-HTTPS resolver; tests pass their own.
export type Resolver = (host: string) => Promise<string[]>;

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp"];

export async function checkWebhookUrl(raw: string, resolve: Resolver = dnsOverHttps): Promise<UrlCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "The webhook URL isn't a valid URL." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "The webhook URL must use https." };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "The webhook URL must not contain a user name or password." };
  if (url.port !== "" && url.port !== "443") return { ok: false, reason: "The webhook URL must use the default https port (443)." };
  if (raw.length > 2000) return { ok: false, reason: "The webhook URL is too long (2000 characters at most)." };

  // URL lower-cases the host and keeps IPv6 in brackets.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIpLiteral(host)) {
    return isPublicIp(host) ? { ok: true, url } : { ok: false, reason: "The webhook URL points to a private or local address." };
  }
  if (host === "localhost" || !host.includes(".") || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: "The webhook URL must use a public host name." };
  }

  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    return { ok: false, reason: "The webhook host name couldn't be looked up. Check it and try again." };
  }
  if (addresses.length === 0) return { ok: false, reason: "The webhook host name doesn't resolve to any address." };
  if (!addresses.every(isPublicIp)) return { ok: false, reason: "The webhook host name resolves to a private or local address." };
  return { ok: true, url };
}

// A and AAAA records through Cloudflare's DNS-over-HTTPS JSON API. A Worker
// can't do a raw DNS lookup, so this is how it sees where a name points.
export async function dnsOverHttps(host: string): Promise<string[]> {
  const out: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`DNS lookup failed: ${res.status}`);
    const body = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    // 1 = A, 28 = AAAA. CNAME answers (5) are followed by the resolver, which
    // lists the final addresses too, so only the address records are kept.
    for (const a of body.Answer ?? []) if (a.type === 1 || a.type === 28) out.push(a.data);
  }
  return out;
}

// --- IP ranges ----------------------------------------------------------------

export function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

// Ranges that are not the public internet (IANA special-purpose registry).
const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (cloud metadata lives here)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and 255.255.255.255 broadcast
];

function isPublicV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return false;
  return !V4_BLOCKED.some(([base, bits]) => {
    const b = ipv4ToInt(base)!;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (b & mask);
  });
}

// Expands an IPv6 address into its eight 16-bit groups (null if malformed).
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  // An embedded IPv4 tail (::ffff:10.0.0.1) becomes two groups.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const n = ipv4ToInt(v4[1]!);
    if (n === null) return null;
    s = s.slice(0, -v4[1]!.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : null;
}

function isPublicV6(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (!g) return false;
  if (g.every((x) => x === 0)) return false; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // ::1 loopback
  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): judge the IPv4 inside.
  const v4Inside = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPublicV4(v4Inside(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicV4(v4Inside(g[6]!, g[7]!));
  if ((g[0]! & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((g[0]! & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((g[0]! & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // 2001:db8::/32 documentation
  return true;
}

export function isPublicIp(ip: string): boolean {
  return ip.includes(":") ? isPublicV6(ip) : isPublicV4(ip);
}

// --- secrets and signatures (Standard Webhooks, as the extension specifies) ---

// The client supplies the secret: "whsec_" + base64 of 24 to 64 random bytes.
export function parseWebhookSecret(secret: string): Uint8Array | null {
  const m = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret);
  if (!m) return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(m[1]!), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
}

const enc = new TextEncoder();

function toBase64(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

// webhook-signature: "v1," + base64(HMAC-SHA256(secret, "<id>.<timestamp>.<body>")).
// The body is signed exactly as sent, so the receiver must verify the raw bytes.
export async function sign(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = parseWebhookSecret(secret);
  if (!key) throw new Error("invalid webhook secret");
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${id}.${timestamp}.${body}`));
  return `v1,${toBase64(mac)}`;
}

// --- sending ------------------------------------------------------------------

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export type PostOutcome =
  | { kind: "delivered"; status: number }
  | { kind: "gone" } // 410: the receiver says the subscription is over
  | { kind: "rejected"; status: number } // 413 and other 4xx that a retry won't fix
  | { kind: "retry"; reason: string }; // 5xx, 429, timeouts, redirects, network errors

// One signed POST. `webhookId` stays the same on every retry of the same
// delivery, so the receiver can drop a repeat; the timestamp and signature are
// made fresh each time (receivers reject timestamps older than 5 minutes).
export async function postSigned(opts: {
  url: string;
  secret: string;
  webhookId: string;
  subscriptionId: string;
  body: string;
  fetcher?: Fetcher;
}): Promise<PostOutcome> {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await sign(opts.secret, opts.webhookId, timestamp, opts.body);
  let res: Response;
  try {
    res = await (opts.fetcher ?? fetch)(opts.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": opts.webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signature,
        "x-mcp-subscription-id": opts.subscriptionId,
      },
      body: opts.body,
      // Never follow a redirect: it could lead to an address we never checked.
      redirect: "manual",
      // A receiver that can't answer in 5 s is retried later, from the queue.
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    return { kind: "retry", reason: err instanceof Error ? err.name : "network error" };
  }
  if (res.status >= 200 && res.status < 300) return { kind: "delivered", status: res.status };
  if (res.status >= 300 && res.status < 400) return { kind: "rejected", status: res.status };
  if (res.status === 410) return { kind: "gone" };
  if (res.status === 408 || res.status === 425 || res.status === 429 || res.status >= 500) return { kind: "retry", reason: `HTTP ${res.status}` };
  return { kind: "rejected", status: res.status };
}

// The extension's endpoint verification, done once at subscribe time before
// any event is sent: a signed { type: "verification", challenge } envelope,
// which the endpoint must answer with 2xx and the same challenge (as the JSON
// body { "challenge": ... } or as plain text). It proves the URL belongs to the
// client that subscribed, so nobody can point our webhooks at a stranger.
export async function verifyEndpoint(url: string, secret: string, fetcher?: Fetcher): Promise<boolean> {
  const challenge = crypto.randomUUID().replaceAll("-", "");
  const webhookId = `msg_verification_${crypto.randomUUID().replaceAll("-", "")}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ type: "verification", challenge });
  try {
    const res = await (fetcher ?? fetch)(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await sign(secret, webhookId, timestamp, body),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status < 200 || res.status >= 300) return false;
    const text = (await res.text()).slice(0, 1000).trim();
    let echoed = text;
    try {
      const json = JSON.parse(text) as { challenge?: unknown };
      if (typeof json.challenge === "string") echoed = json.challenge;
    } catch {
      // Plain text answer: use it as it is.
    }
    return timingSafeEqual(echoed, challenge);
  } catch {
    return false;
  }
}

// Compares two strings without returning early, so response timing can't
// reveal how much of the challenge matched.
function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
