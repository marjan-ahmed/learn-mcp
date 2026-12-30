// The header, footer and brand that every page a person sees shares: the
// website (src/site/pages.ts, on Cloudflare Pages) and the sign-in and consent
// pages (on this Worker).

import { BRAND_ICON_WEBP } from "./brand-icon";

// Where the website is published (scripts/build-site.ts). Sign-in pages link here.
export const SITE_URL = "https://getslate.pages.dev";

// The address a student pastes into Claude or ChatGPT.
export const MCP_URL = "https://slate.marjan-ahmed.workers.dev/mcp";

// Where students, and the Claude and ChatGPT directory reviewers, can write.
export const CONTACT_EMAIL = "hafizmohd.marjan@gmail.com";

export const ICON_PATH = "/icon.webp";
export const LEGACY_ICON_PATH = "/icon.svg";
export const ICON_MIME = "image/webp";

export function iconResponse(): Response {
  const bytes = Uint8Array.from(atob(BRAND_ICON_WEBP), (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: { "content-type": ICON_MIME, "cache-control": "public, max-age=86400" } });
}

const SKIP = `<a class="skip" href="#main">Skip to the page</a>`;
const WORDMARK = `<img src="${ICON_PATH}" alt="" width="32" height="32">Slate`;

export function siteHeader(): string {
  return `${SKIP}
<header class="top"><div class="w">
  <a class="wordmark" href="/">${WORDMARK}</a>
  <nav aria-label="Main"><a class="wide" href="/#class">Your class</a><a class="wide" href="/#marking">Marking</a><a class="wide" href="/#plans">Plans</a><a href="/docs">Guide</a><a class="button primary" href="/#connect">Connect</a></nav>
</div></header>`;
}

// The sign-in, consent and pay pages say only what is happening. There is no
// menu to tap away with, and every link opens in a new tab, so reading the
// privacy policy doesn't throw away the connection the person is making.
export function slimHeader(doing: string): string {
  return `${SKIP}
<header class="top"><div class="w">
  <a class="wordmark" href="${SITE_URL}/" target="_blank" rel="noopener">${WORDMARK}</a>
  <p class="step">${doing}</p>
</div></header>`;
}

// The bottom of every page is the slate again: a wooden tray with chalk on it,
// then the board. On the website it ends with one more go. The sign-in, consent
// and pay pages get the tray and the links only, so nothing pulls the person
// away from the step they are on. Those pages are on another address, so there
// the links are full ones and open in a new tab.
export function siteFooter(newTab = false): string {
  const to = newTab ? ` target="_blank" rel="noopener"` : "";
  const at = newTab ? SITE_URL : "";
  const link = (path: string, name: string) => `<li><a href="${at}${path}"${to}>${name}</a></li>`;
  return `<footer class="bottom dark${newTab ? " slim" : ""}">
<div class="tray" aria-hidden="true"><div class="w"><i></i><i></i><i></i></div></div>
<div class="w">
  ${newTab ? "" : `<div class="turn"><p class="big-chalk">Your turn</p><div><p>Pick one syllabus point. Learn it, write it, check it, wipe it.</p><a class="button primary big" href="/#connect">Connect Slate</a></div></div>`}
  <nav aria-label="Footer">
    <div><p>Study</p><ul>${link("/docs", "Guide")}${link("/#plans", "Plans")}${link("/#topics", "All 16 topics")}</ul></div>
    <div><p>Help</p><ul>${link("/support", "Support")}${link("/privacy", "Privacy")}${link("/terms", "Terms")}</ul></div>
    <div class="write"><p>Write to us</p><ul><li><a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a></li></ul></div>
  </nav>
  <p class="small">Slate is an independent project. It is not affiliated with or endorsed by the Aga Khan University Examination Board, Anthropic or OpenAI.${newTab ? "" : ` The official syllabus is on <a href="https://examinationboard.aku.edu/learning-materials">AKU-EB's website</a>.`}</p>
</div></footer>`;
}
