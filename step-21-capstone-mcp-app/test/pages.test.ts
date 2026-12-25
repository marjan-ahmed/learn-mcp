import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The sign-in and consent pages run one inline script each, built from a
// shared part (POST_AND_FOLLOW in src/auth/pages.ts) plus the page's own. The
// parts share one scope, so declaring the same name twice is a SyntaxError and
// the browser runs NONE of the script: the buttons do nothing. That happened
// to /consent on the deployed step 7 server (Allow did nothing), so this file
// checks every page's script for it, and checks what /consent now says.
//
// Workers can't compile code from a string (no eval or new Function), so the
// check reads the script's top-level declarations instead of parsing it.

const ORIGIN = env.BETTER_AUTH_URL;

async function get(path: string, cookie = ""): Promise<string> {
  const res = await exports.default.fetch(new Request(new URL(path, ORIGIN), { headers: cookie ? { cookie } : {}, redirect: "manual" }));
  expect(res.status, path).toBe(200);
  return res.text();
}

function scriptOf(html: string): string {
  const match = html.match(/<script>([\s\S]*)<\/script>/);
  expect(match, "page has an inline script").not.toBeNull();
  return match![1]!;
}

// The names a script declares at its top level (two spaces in, the way every
// page script here is indented), with how often each is declared.
function topLevelDeclarations(script: string): Map<string, number> {
  const seen = new Map<string, number>();
  for (const m of script.matchAll(/^ {2}(?:const|let|var|function|class) +([A-Za-z_$][\w$]*)/gm)) {
    seen.set(m[1]!, (seen.get(m[1]!) ?? 0) + 1);
  }
  return seen;
}

describe("page scripts", () => {
  it("the check itself catches a name declared twice", () => {
    const twice = topLevelDeclarations("\n  const params = 1;\n  const params = 2;\n");
    expect(twice.get("params")).toBe(2);
  });

  for (const path of ["/sign-in", "/consent"]) {
    it(`${path} declares each top-level name only once, so the whole script runs`, async () => {
      const declared = topLevelDeclarations(scriptOf(await get(path)));
      expect(declared.size).toBeGreaterThan(0);
      const repeated = [...declared].filter(([, n]) => n > 1).map(([name]) => name);
      expect(repeated, `${path} repeats`).toEqual([]);
    });
  }
});

describe("the consent page", () => {
  async function signUp(): Promise<{ cookie: string; orgName: string }> {
    const email = `consent-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const res = await exports.default.fetch(
      new Request(new URL("/api/auth/sign-up/email", ORIGIN), {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "cf-connecting-ip": `198.51.100.${Math.floor(Math.random() * 250) + 1}` },
        body: JSON.stringify({ email, password: "correct-horse-battery", name: "Casey <b>Consent</b>" }),
      }),
    );
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
    const { user } = (await res.json()) as { user: { id: string } };
    const org = await env.DB.prepare(
      "SELECT o.name FROM organization o JOIN member m ON m.organizationId = o.id WHERE m.userId = ?",
    ).bind(user.id).first<{ name: string }>();
    return { cookie, orgName: org!.name };
  }

  it("names the company the app will act in, escaped", async () => {
    const { cookie, orgName } = await signUp();
    const html = await get("/consent", cookie);
    const escaped = orgName.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
    expect(html).toContain(`inside <b>${escaped}</b>`);
    // A name with markup in it is shown as text, never as HTML.
    expect(html).not.toContain("<b>Consent</b>");
  });

  it("falls back to 'your company' when nobody is signed in", async () => {
    expect(await get("/consent")).toContain("inside your company");
  });

  it("keeps each permission's label and detail apart for screen readers and copied text", async () => {
    const html = await get("/consent");
    expect(html).toContain(`<b>Read your company's sales</b><span><span class="sr">: </span>customers, products, orders and summaries</span>`);
    expect(html).toContain("Record new orders");
  });

  it("tells the user the app can start reports and show the plan, without a checkout on the page", async () => {
    const html = await get("/consent");
    expect(html).toContain("Start reports and imports");
    expect(html).toContain("Show your plan and usage");
    // Paying happens on Stripe's own page, never here.
    expect(html).not.toMatch(/card number|checkout\.stripe\.com|<input/i);
  });
});
