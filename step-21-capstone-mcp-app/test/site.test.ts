import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { CONTACT_EMAIL, ICON_MIME, ICON_PATH, LEGACY_ICON_PATH, SITE_URL } from "../src/auth/layout";
import { docsPage, homePage, notFoundPage, privacyPage, supportPage, termsPage } from "../src/site/pages";
import { withOwner } from "./neon";

// The website is published to Cloudflare Pages from these functions. The Worker
// serves only the sign-in pages, and sends the old addresses to the website.

const get = (path: string) => exports.default.fetch(new Request(new URL(path, env.BETTER_AUTH_URL)));

describe("the website", () => {
  const PAGES = { home: homePage, docs: () => docsPage("https://slate.example/mcp"), privacy: privacyPage, terms: termsPage, support: supportPage, notFound: notFoundPage };
  it.each(Object.entries(PAGES))("%s has the header, the footer and a way to reach us", async (_name, render) => {
    const html = await render().text();
    expect(html).toContain('<header class="top">');
    expect(html).toContain(`<img src="${ICON_PATH}" alt=""`);
    expect(html).toContain(`<link rel="icon" type="${ICON_MIME}" href="${ICON_PATH}">`);
    for (const link of ["/docs", "/support", "/privacy", "/terms"]) expect(html).toContain(`href="${link}"`);
    expect(html).toContain(`mailto:${CONTACT_EMAIL}`);
  });

  it("gives the server's address in the guide", async () => {
    expect(await PAGES.docs().text()).toMatch(/<code[^>]*>https:\/\/slate\.example\/mcp<\/code>/);
  });

  it("names every tool in the guide's technical list", async () => {
    const html = await PAGES.docs().text();
    for (const tool of ["today", "get_my_plan", "upgrade_plan", "redeem_seat_code", "check_answer", "mock_paper"]) expect(html).toContain(`<code>${tool}</code>`);
  });

  // Counts of past papers stay inside the app, beside the SLO they count. AKU-EB
  // hasn't agreed to their use, so the marketing pages never sell with them.
  it("sells with no count of past papers", async () => {
    const html = (await homePage().text()).replace(/<style>[\s\S]*?<\/style>/, "");
    expect(html).not.toContain('id="most-asked"');
    expect(html).not.toMatch(/most asked|asked (once|\d+ times)|came in \d+ of|past papers counted|\d+ of (the )?\d+ (past )?papers/i);
  });

  it("says payments are in test mode where it gives a price", async () => {
    expect(await homePage().text()).toContain("Payments are in test mode");
  });

  // The order and the facts are the point of the page, so they are checked.
  it("shows the demo, the value, the comparison, then the price with its terms", async () => {
    const html = (await homePage().text()).replace(/<style>[\s\S]*?<\/style>/, "").replaceAll("&nbsp;", " ");
    const main = html.slice(html.indexOf('id="demo"'), html.indexOf("How to get the 30-day pass"));
    const at = ['id="demo"', "in 30 days</h2>", 'class="vs"', "<b>Rs 499</b>", "About Rs 17 a day for 30 days", "It does not renew by itself.", "There are no refunds", "Get the 30-day pass for Rs 499"].map((text) => main.indexOf(text));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // No price above the comparison.
    expect(main.slice(0, main.indexOf('class="vs"'))).not.toContain("499");
  });

  it("offers two plans, with no timer and no price that was never charged", async () => {
    const html = await homePage().text();
    const plans = html.slice(html.indexOf('id="plans"'), html.indexOf('id="parents"'));
    expect([...plans.matchAll(/<th scope="col">([^<]+)/g)].map((m) => m[1])).toEqual(["Free", "Monthly"]);
    expect(plans).not.toMatch(/<(s|del|strike)>|line-through|countdown|% off|discount|limited time/i);
  });

  it("says there are no refunds in the terms too", async () => {
    expect(await PAGES.terms().text()).toMatch(/does not renew by itself.*There are no refunds/s);
  });

  it("counts a view of the plans as a number and nothing else", async () => {
    const send = (origin: string) => exports.default.fetch(new Request(new URL("/count/plans", env.BETTER_AUTH_URL), { method: "POST", headers: { origin } }));
    const views = () => withOwner(async (c) => (await c.query<{ n: number }>("SELECT coalesce(sum(views), 0)::int AS n FROM page_counts")).rows[0]!.n);
    const before = await views();
    expect((await send(SITE_URL)).status).toBe(204);
    expect((await send("https://evil.example")).status).toBe(403);
    expect(await views()).toBe(before + 1);
    expect(homePage().headers.get("content-security-policy")).toContain("connect-src 'self' https://slate.");
  });

  it("can be found by search engines, except the page for a wrong address", async () => {
    for (const [name, render] of Object.entries(PAGES)) {
      const html = await render().text();
      expect(html.includes('content="noindex"'), name).toBe(name === "notFound");
      expect(html.includes(`<link rel="canonical" href="${SITE_URL}/`), name).toBe(name !== "notFound");
    }
  });

  it.each(["/", "/docs", "/privacy", "/terms", "/support"])("%s on the Worker leads to the website", async (path) => {
    const res = await exports.default.fetch(new Request(new URL(path, env.BETTER_AUTH_URL), { redirect: "manual" }));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${SITE_URL}${path}`);
  });

  it.each(["/sign-in", "/consent"])("%s links to the website by its full address", async (path) => {
    const html = await (await get(path)).text();
    for (const link of ["/docs", "/support", "/privacy", "/terms"]) expect(html).toContain(`href="${SITE_URL}${link}"`);
    expect(html).not.toMatch(/href="\/(docs|support|privacy|terms)?"/);
  });

  it("serves an icon", async () => {
    const res = await get(ICON_PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(ICON_MIME);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(bytes.slice(8, 12))).toBe("WEBP");
    // Followed, the redirect would read as the icon's own 200.
    const legacy = await exports.default.fetch(new Request(new URL(LEGACY_ICON_PATH, env.BETTER_AUTH_URL), { redirect: "manual" }));
    expect(legacy.status).toBe(302);
    expect(new URL(legacy.headers.get("location")!).pathname).toBe(ICON_PATH);
  });
});

describe("the fonts", () => {
  it("come from this server, which the content security policy allows", async () => {
    for (const name of ["unbounded", "onest", "gaegu"]) {
      const res = await exports.default.fetch(new Request(new URL(`/fonts/${name}.woff2`, env.BETTER_AUTH_URL)));
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type")).toBe("font/woff2");
      expect(new TextDecoder().decode((await res.arrayBuffer()).slice(0, 4))).toBe("wOF2");
    }
    const page = await get("/sign-in");
    expect(page.headers.get("content-security-policy")).toContain("font-src 'self'");
  });
});
