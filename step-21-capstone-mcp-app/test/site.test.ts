import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { CONTACT_EMAIL, SITE_URL } from "../src/auth/layout";
import { docsPage, homePage, notFoundPage, privacyPage, supportPage, termsPage } from "../src/site/pages";

// The website is published to Cloudflare Pages from these functions. The Worker
// serves only the sign-in pages, and sends the old addresses to the website.

const get = (path: string) => exports.default.fetch(new Request(new URL(path, env.BETTER_AUTH_URL)));

describe("the website", () => {
  const PAGES = { home: homePage, docs: () => docsPage("https://slate.example/mcp"), privacy: privacyPage, terms: termsPage, support: supportPage, notFound: notFoundPage };
  it.each(Object.entries(PAGES))("%s has the header, the footer and a way to reach us", async (_name, render) => {
    const html = await render().text();
    expect(html).toContain('<header class="top">');
    for (const link of ["/docs", "/support", "/privacy", "/terms"]) expect(html).toContain(`href="${link}"`);
    expect(html).toContain(`mailto:${CONTACT_EMAIL}`);
  });

  it("gives the server's address in the guide", async () => {
    expect(await PAGES.docs().text()).toContain("<code>https://slate.example/mcp</code>");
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
    expect((await get("/icon.svg")).headers.get("content-type")).toBe("image/svg+xml");
  });
});

describe("the fonts", () => {
  it("come from this server, which the content security policy allows", async () => {
    for (const name of ["lexend", "caveat"]) {
      const res = await exports.default.fetch(new Request(new URL(`/fonts/${name}.woff2`, env.BETTER_AUTH_URL)));
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type")).toBe("font/woff2");
      expect(new TextDecoder().decode((await res.arrayBuffer()).slice(0, 4))).toBe("wOF2");
    }
    const page = await get("/sign-in");
    expect(page.headers.get("content-security-policy")).toContain("font-src 'self'");
  });
});
