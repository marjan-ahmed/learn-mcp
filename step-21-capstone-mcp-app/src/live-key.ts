// The answer key of a question the assistant wrote, sealed so it never goes back to
// the chat before the student answers.
//
// The assistant writes a question and its key in one call (practice_question or
// show_test). Slate checks it, then seals everything that gives the answer away
// (the letter, the working, why each wrong option is wrong, the mark points and the
// book line) with AES-GCM. The tool's answer carries only the questions and this
// sealed text, which neither the model nor the student can read. The card sends it
// back through reveal_answers, a tool only the card can call, once the student has
// finished. Nothing is stored: the sealed text is the key.
//
// It is bound to the company, the person and the test, and it expires, so a sealed
// text copied out of one chat opens nothing for anyone else. The secret is the
// CONFIRM_STATE_KEY Worker secret, stretched with a label of its own so the two uses
// never share a key.

export type Key = {
  correct: string | null;
  working: string | null;
  why_wrong: (string | null)[];
  points: string[];
  quote: string;
};

type Who = { orgId: string; userId: string };
type Payload = { o: string; u: string; t: string; e: number; k: Key[] };

// Long enough to come back to a test the next day, short enough that an old chat
// log opens nothing.
export const KEY_TTL_SECONDS = 7 * 24 * 60 * 60;

const LABEL = "slate.live-key.v1";

async function aes(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error("CONFIRM_STATE_KEY is not set.");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${LABEL}\u0000${secret}`));
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function sealKey(secret: string, who: Who, testId: string, keys: Key[], now = Date.now()): Promise<string> {
  const payload: Payload = { o: who.orgId, u: who.userId, t: testId, e: Math.floor(now / 1000) + KEY_TTL_SECONDS, k: keys };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(testId) }, await aes(secret), new TextEncoder().encode(JSON.stringify(payload)));
  const out = new Uint8Array(iv.length + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), iv.length);
  return toBase64Url(out);
}

// The keys, or null when the text was changed, belongs to another person or test, or
// has expired. Fails closed: any doubt is null.
export async function openKey(secret: string, who: Who, testId: string, sealed: string, now = Date.now()): Promise<Key[] | null> {
  try {
    const bytes = fromBase64Url(sealed);
    if (bytes.length < 13) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(testId) }, await aes(secret), bytes.slice(12));
    const payload = JSON.parse(new TextDecoder().decode(plain)) as Payload;
    if (payload.o !== who.orgId || payload.u !== who.userId || payload.t !== testId) return null;
    if (payload.e < Math.floor(now / 1000)) return null;
    return payload.k;
  } catch {
    return null;
  }
}
