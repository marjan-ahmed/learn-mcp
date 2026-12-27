// The header, footer and brand that every page a person sees shares: the
// website (src/site/pages.ts, on Cloudflare Pages) and the sign-in and consent
// pages (on this Worker).

// Where the website is published (scripts/build-site.ts). Sign-in pages link here.
export const SITE_URL = "https://getslate.pages.dev";

// Where students, and the Claude and ChatGPT directory reviewers, can write.
export const CONTACT_EMAIL = "hafizmohd.marjan@gmail.com";

export const ICON_PATH = "/icon.svg";

// A school slate, the thing the name comes from: also the directory listing icon.
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#2741c9"/><rect x="9" y="13" width="46" height="38" rx="7" fill="#b9814a"/><rect x="15" y="19" width="34" height="26" rx="3" fill="#24313d"/><path d="M21 28h20M21 36h11" stroke="#f4f7f2" stroke-width="3.5" stroke-linecap="round"/><path d="M38 36l3 3 6-7" fill="none" stroke="#ffd23f" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function iconResponse(): Response {
  return new Response(ICON, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
}

// On the sign-in and consent pages the links open in a new tab, so reading the
// privacy policy doesn't throw away the connection the person is making.
// The website is on another address, so those links are full ones too.
const site = (newTab: boolean) => (newTab ? SITE_URL : "");
const open = (newTab: boolean) => (newTab ? ` target="_blank" rel="noopener"` : "");

export function siteHeader(newTab = false): string {
  const [to, at] = [open(newTab), site(newTab)];
  return `<header class="top"><div class="bar">
  <a class="wordmark" href="${at}/"${to}><i aria-hidden="true"></i>Slate</a>
  <nav aria-label="Main"><a href="${at}/#how"${to}>How it works</a><a href="${at}/docs"${to}>Guide</a><a href="${at}/support"${to}>Support</a><a class="cta" href="${at}/docs#connect"${to}>Connect</a></nav>
</div></header>`;
}

export function siteFooter(newTab = false): string {
  const [to, at] = [open(newTab), site(newTab)];
  return `<footer class="bottom"><div class="bar">
  <div>
    <p class="wordmark"><i aria-hidden="true"></i>Slate</p>
      <p>Write, check, wipe, try again.</p>
  </div>
  <nav aria-label="Footer"><a href="${at}/docs"${to}>Guide</a><a href="${at}/support"${to}>Support</a><a href="${at}/privacy"${to}>Privacy</a><a href="${at}/terms"${to}>Terms</a><a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a></nav>
</div>
<p class="bar small">Slate is an independent project. It is not affiliated with or endorsed by the Aga Khan University Examination Board, Anthropic or OpenAI.</p>
</footer>`;
}
