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
  it("says the app reaches only the person's own study space", async () => {
    expect(await get("/consent")).toContain("only your own study space");
  });
});

describe("the app that is connecting", () => {
  const asking = (path: string, id: string) => get(`${path}?client_id=${encodeURIComponent(id)}`);

  it("is named in the header, only when its address is exactly right", async () => {
    for (const path of ["/sign-in", "/consent"]) {
      expect(await asking(path, "https://claude.ai/oauth/client.json")).toContain("Connecting Slate to Claude<");
      expect(await asking(path, "https://chatgpt.com/oauth/client.json")).toContain("Connecting Slate to ChatGPT<");
      expect(await asking(path, "https://claude.ai.example.com/client.json")).toContain(">Connecting Slate<");
      expect(await get(path)).toContain(">Connecting Slate<");
    }
  });

  it("can't put markup in the page", async () => {
    const html = await asking("/consent", "<img src=x onerror=alert(1)>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });

  it("is a step, so there is no menu and no search listing", async () => {
    for (const path of ["/sign-in", "/consent"]) {
      const html = await get(path);
      expect(html).not.toContain('aria-label="Main"');
      expect(html).toContain('content="noindex"');
    }
  });
});

describe("the sign-in page", () => {
  it("offers Google, and email with a password", async () => {
    const html = await get("/sign-in");
    expect(html).toContain("Continue with Google");
    expect(html).toMatch(/type="password"/);
    // For every subject, not one.
    expect(html).toContain("your AKU-EB subjects");
  });

  for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const) {
    it(`offers only email when ${name} isn't set`, async () => {
      const secrets = env as unknown as Record<typeof name, string>;
      const kept = secrets[name];
      secrets[name] = "";
      try {
        const html = await get("/sign-in");
        expect(html).not.toContain("Continue with Google");
        // A listener on the missing button would stop the whole script.
        expect(html).not.toContain('getElementById("google")');
        expect(html).not.toContain("or use your email");
        expect(html).toMatch(/type="password"/);
        expect(scriptOf(html)).toContain('document.getElementById("form")');
      } finally {
        secrets[name] = kept;
      }
    });
  }
});
