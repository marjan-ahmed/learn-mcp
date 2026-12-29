// The shared look and safety rules for every page this server shows a person:
// the website, /sign-in and /consent.
//
// Plain HTML with a little inline script: no framework, nothing to build, and
// nothing loaded from any other site (the three fonts come from this Worker), so
// the strict content security policy below can stay strict. Values that come from
// the database go through escapeHtml before they are put in the page, and
// scripts read form values rather than markup.
//
// The look is called Late night: a near-black slate in a wooden frame, neon lime
// and hot pink, and a ruled notebook page for what the book says.

import { ICON_PATH, slimHeader, siteFooter } from "./layout";

const STYLE = `
  @font-face { font-family: "Unbounded"; src: url(/fonts/unbounded.woff2) format("woff2"); font-weight: 600; font-display: swap; }
  @font-face { font-family: "Onest"; src: url(/fonts/onest.woff2) format("woff2"); font-weight: 400 600; font-display: swap; }
  @font-face { font-family: "Gaegu"; src: url(/fonts/gaegu.woff2) format("woff2"); font-weight: 700; font-display: swap; }
  /* The phone's own font, sized to take the same room, so nothing jumps when ours arrive. */
  @font-face { font-family: "Unbounded fallback"; src: local("Arial Bold"), local("Roboto Bold"), local("Roboto-Bold"); font-weight: 600; size-adjust: 128.2%; ascent-override: 78.0%; descent-override: 19.5%; line-gap-override: 0%; }
  @font-face { font-family: "Onest fallback"; src: local("Arial"), local("Roboto"), local("Roboto-Regular"); font-weight: 400 600; size-adjust: 104.1%; ascent-override: 93.2%; descent-override: 29.8%; line-gap-override: 0%; }
  @font-face { font-family: "Gaegu fallback"; src: local("Arial"), local("Roboto"), local("Roboto-Regular"); font-weight: 700; size-adjust: 96.8%; ascent-override: 78.5%; descent-override: 24.8%; line-gap-override: 0%; }
  :root {
    --ink: #1d2024; --page: #f4f5f1; --lime: #d5ff5c; --pink: #ff9ecb; --soft: #4c535b; --dust: #c3cad0; --red: #b81c4a; --white: #ffffff;
    --wood: #c98a4d; --rule: #d3d6d0; --edge: #6d747b; --danger-bg: #fde8ee; --ring: var(--ink); --muted: var(--soft);
    --head: "Unbounded", "Unbounded fallback", system-ui, sans-serif;
    --chalk: "Gaegu", "Gaegu fallback", cursive;
    --ease: 180ms cubic-bezier(.22, 1, .36, 1);
    color-scheme: light;
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; scroll-behavior: smooth; scroll-padding-top: 4.5rem; overflow-x: clip; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; color: var(--ink); background: var(--page); font: 400 1rem/1.5 "Onest", "Onest fallback", system-ui, sans-serif; overflow-wrap: break-word; }
  main { flex: 1; }
  h1, h2, h3, p, ol, ul, fieldset { margin: 0; padding: 0; }
  h1, h2, h3, .wordmark { font-family: var(--head); font-weight: 600; letter-spacing: -0.045em; text-wrap: balance; }
  h1 { font-size: clamp(1.75rem, 5vw, 3rem); line-height: 1.08; }
  h2 { font-size: clamp(1.75rem, 4vw, 2.75rem); line-height: 1.1; }
  h3 { font-size: 1.125rem; line-height: 1.3; letter-spacing: -0.03em; }
  b { font-weight: 600; }
  a { color: inherit; text-underline-offset: 0.2em; }
  fieldset { border: 0; min-width: 0; }
  [hidden] { display: none !important; }
  .soft, .lede { color: var(--muted); }
  .lede { font-size: 1.125rem; }
  .w { width: 100%; max-width: 75rem; margin-inline: auto; padding-inline: 1.25rem; }
  .dark { --ring: var(--lime); --muted: var(--dust); color: var(--page); background: var(--ink); }
  .lime, .pink { --muted: var(--ink); }
  .lime { background: var(--lime); }
  .pink { background: var(--pink); }
  :is(a, button, summary, input, code):focus-visible, .seg input:focus-visible + span, .picks input:focus-visible + span { outline: 3px solid var(--ring); outline-offset: 3px; }
  /* Read by screen readers and kept when text is copied, but not shown. */
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .skip { position: absolute; left: 1rem; top: -6rem; z-index: 9; padding: 0.75rem 1.25rem; border-radius: 999px; background: var(--lime); color: var(--ink); font-weight: 600; }
  .skip:focus { top: 0.4rem; }

  /* Header. One line on every screen; it stays put, so Connect is one tap away. */
  .top { position: sticky; top: 0; z-index: 5; background: var(--page); }
  .top .w { display: flex; align-items: center; gap: 0.25rem; min-height: 3.5rem; }
  .wordmark { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; margin-right: auto; font-size: 1.125rem; text-decoration: none; }
  .wordmark i { flex: none; width: 1.5rem; height: 1.25rem; border-radius: 0.3rem; border: 0.18rem solid var(--wood); background: var(--ink); }
  .top nav { display: flex; align-items: center; gap: 0.25rem; }
  .top nav a:not(.button) { display: flex; align-items: center; min-height: 2.75rem; padding-inline: 0.75rem; text-decoration: none; border-radius: 999px; }
  .top nav a[aria-current] { font-weight: 600; text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: 0.35em; }
  .top .wide { display: none !important; }
  @media (max-width: 22.5rem) { .top .w { padding-inline: 1rem; } .top nav { gap: 0; } .top nav a:not(.button) { padding-inline: 0.5rem; } .top .button { padding-inline: 0.8rem; } .top a { font-size: min(1rem, 4.9vw); } }
  .top .step { font-size: 0.9375rem; text-align: right; line-height: 1.3; }

  /* Buttons. */
  button, .button {
    display: inline-flex; align-items: center; justify-content: center; gap: 0.6rem; min-height: 2.75rem; padding: 0.5rem 1.25rem; cursor: pointer;
    border: 2px solid var(--ink); border-radius: 999px; background: var(--white); color: var(--ink); font: 600 1rem/1.25 "Onest", "Onest fallback", system-ui, sans-serif; text-decoration: none; transition: background-color var(--ease), color var(--ease);
  }
  .primary { background: var(--ink); color: var(--page); }
  .dark .primary { background: var(--lime); border-color: var(--lime); color: var(--ink); }
  .big { min-height: 3.25rem; padding-inline: 1.75rem; font-size: 1.125rem; }
  button:active, .button:active { transform: scale(0.98); }
  button svg { width: 1.25rem; height: 1.25rem; flex: none; }
  button[disabled] { cursor: progress; opacity: 0.65; }
  .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.25rem; }
  .actions button { flex: 1 1 8rem; min-height: 3rem; }

  /* A row of choices: radio buttons underneath, so it works with no script. */
  legend { padding: 0; margin-bottom: 0.5rem; font-weight: 600; }
  .seg > div { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 2px; padding: 3px; border: 2px solid var(--ink); border-radius: 1.75rem; background: var(--white); }
  .seg label { position: relative; display: grid; }
  .seg input, .picks input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
  .seg span { display: grid; place-items: center; min-height: 2.75rem; padding: 0.25rem 0.5rem; border-radius: 1.5rem; font-weight: 600; text-align: center; line-height: 1.2; transition: background-color var(--ease), color var(--ease); }
  .seg input:checked + span { background: var(--ink); color: var(--page); }
  .dark .seg > div { background: transparent; border-color: var(--page); }
  .dark .seg input:checked + span { background: var(--lime); color: var(--ink); }

  /* Connect Slate: used on the home page and in the guide. */
  .con { display: grid; gap: 1.25rem; min-width: 0; }
  .addr { display: grid; gap: 0.5rem; }
  .addr code { padding: 0.75rem 1rem; border: 2px solid var(--ink); border-radius: 1rem; background: var(--white); font: 400 1rem/1.5 ui-monospace, Consolas, monospace; overflow-wrap: anywhere; user-select: all; }
  .addr p { min-height: 1.5rem; }
  .steps { list-style: none; counter-reset: n; display: grid; gap: 0.75rem; }
  .steps li { counter-increment: n; display: grid; grid-template-columns: 2rem minmax(0, 1fr); }
  .steps li::before { content: counter(n); font: 700 1.75rem/1.5rem var(--chalk); color: var(--red); }
  @supports selector(:has(*)) {
    .con:has(.on-claude:checked) .chatgpt, .con:has(.on-chatgpt:checked) .claude { display: none; }
    .con h3 { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  }
  .way { display: grid; gap: 1rem; }
  @media (min-width: 40rem) { .addr { grid-template-columns: minmax(0, 1fr) auto; } .addr p { grid-column: 1 / -1; } .addr button { min-width: 9.5rem; } }

  details { border-bottom: 1px solid var(--rule); }
  summary { display: flex; align-items: center; justify-content: space-between; gap: 1rem; min-height: 3.25rem; padding-block: 0.75rem; font-weight: 600; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::after { content: ""; flex: none; width: 0.55rem; height: 0.55rem; margin-right: 0.35rem; border: solid currentColor; border-width: 0 2.5px 2.5px 0; transform: rotate(45deg); transition: transform var(--ease); }
  details[open] > summary::after { transform: rotate(225deg); }
  details > p { padding-bottom: 1.25rem; max-width: 60ch; }

  /* Documents: the sections listed beside the text. */
  .doc-top { padding-block: 2.5rem; }
  .doc-top .lede { margin-top: 0.75rem; max-width: 40rem; }
  .doc { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2rem 4rem; padding-block: 1.5rem 4rem; }
  .toc { display: flex; flex-wrap: wrap; column-gap: 1.25rem; }
  .toc a { display: flex; align-items: center; min-width: 2.75rem; min-height: 2.75rem; }
  .text { max-width: 44rem; min-width: 0; }
  .text > * + * { margin-top: 1rem; }
  .text h2 { font-size: 1.375rem; margin-top: 3rem; }
  .text h2:first-child { margin-top: 0; }
  .text > :is(ul, ol) { padding-left: 1.25rem; display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.5rem; overflow-wrap: anywhere; }
  .text code { overflow-wrap: anywhere; }
  .says { list-style: none; padding: 0 !important; gap: 0.75rem !important; }
  .says li { justify-self: start; max-width: 100%; padding: 0.75rem 1rem; border-radius: 1.25rem 1.25rem 1.25rem 0.375rem; background: var(--white); font-weight: 600; }
  .says li:nth-child(even) { background: var(--lime); }
  .text table { width: 100%; margin: 0.5rem 0 1.5rem; border-collapse: collapse; font-size: 0.9375rem; }
  .text th, .text td { text-align: left; vertical-align: top; padding: 0.75rem 0.75rem 0.75rem 0; border-bottom: 1px solid var(--rule); overflow-wrap: anywhere; }

  /* Sign in, consent and pay: the form first, a tip beside or below it. */
  .layout { width: 100%; max-width: 64rem; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2.5rem; align-content: center; align-items: start; }
  .layout > * { min-width: 0; }
  .layout h1 { font-size: 1.75rem; }
  .layout h1 + p { margin-top: 0.75rem; }
  .or { display: flex; align-items: center; gap: 0.75rem; margin-block: 1.25rem; color: var(--soft); text-align: center; }
  .or::before, .or::after { content: ""; flex: 1; border-top: 1px solid var(--edge); }
  .mode { margin-top: 1.25rem; }
  .field { display: block; margin-top: 1rem; }
  .field span { display: block; font-weight: 600; margin-bottom: 0.375rem; }
  .field input { width: 100%; min-height: 3rem; padding: 0.5rem 1rem; font: inherit; color: var(--ink); background: var(--white); border: 2px solid var(--edge); border-radius: 1rem; }
  .field input::placeholder { color: var(--soft); opacity: 1; }
  .hint { color: var(--soft); font-size: 0.9375rem; margin-top: 0.5rem; }
  .error { margin-top: 1rem; padding: 0.75rem 1rem; border-radius: 1rem; background: var(--danger-bg); color: #9b1238; font-weight: 600; }
  .error:empty { display: none; }
  .foot { color: var(--soft); font-size: 0.9375rem; margin-top: 1.25rem; }
  .app { overflow-wrap: anywhere; }
  .picks { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 1.25rem; }
  .picks label { position: relative; }
  .picks span { display: flex; align-items: center; gap: 0.35rem; min-height: 2.75rem; padding: 0 1rem; border: 2px solid var(--edge); border-radius: 999px; background: var(--white); transition: background-color var(--ease); }
  .picks input:checked + span { background: var(--lime); border-color: var(--ink); font-weight: 600; }
  .picks input:checked + span::before { content: "✓"; }
  .slip { list-style: none; margin-top: 1.25rem; }
  .slip li { padding-block: 0.75rem; border-top: 1px solid var(--rule); }
  .slip b, .slip b + span { display: block; }
  .slip b + span { color: var(--soft); }
  .tech { border-block: 1px solid var(--rule); }
  .tech code { overflow-wrap: anywhere; }
  .tip { padding: 1.5rem 1.25rem; border-radius: 1.75rem; background: var(--lime); }
  .tip h2 { font-size: 1.375rem; }
  .tip > * + * { margin-top: 1rem; }
  .words > div { display: grid; grid-template-columns: 1fr 1fr; }
  .words > div { grid-auto-flow: row; }
  .answer { display: grid; gap: 0.5rem; }
  .answer .asks, .q { font-weight: 600; }
  .q em { font-style: normal; text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: 0.2em; }
  .answer .steps span { display: block; font-variant-numeric: tabular-nums; }
  @supports selector(:has(*)) {
    .answers { display: grid; }
    .answer { grid-area: 1 / 1; visibility: hidden; align-content: start; }
    .tip:has(#w-state:checked) .a-state, .tip:has(#w-define:checked) .a-define, .tip:has(#w-calculate:checked) .a-calculate, .tip:has(#w-explain:checked) .a-explain { visibility: visible; }
  }
  .asklist { list-style: none; display: grid; gap: 0.75rem; }
  .asklist li { background: var(--white); border-radius: 1rem; padding: 0.75rem 1rem; }
  #qr svg { display: block; width: 100%; max-width: 18rem; height: auto; margin-top: 1rem; border-radius: 1rem; }
  #say { margin-top: 1rem; font-weight: 600; }
  #say:empty { display: none; }

  /* Footer: a chalk tray, then the board. */
  .bottom { margin-top: auto; padding-bottom: 2.5rem; }
  .tray { height: 1.25rem; background: linear-gradient(#d79a5c, #b9783f); box-shadow: inset 0 2px 0 rgba(255, 240, 215, 0.6), 0 6px 10px rgba(0, 0, 0, 0.35); }
  .tray .w { display: flex; justify-content: flex-end; gap: 0.75rem; }
  .tray i { width: 4.5rem; height: 0.8rem; margin-top: -0.55rem; border-radius: 0.25rem 0.4rem 0.4rem 0.25rem; background: var(--lime); box-shadow: inset 0 -3px 0 rgba(29, 32, 36, 0.18); }
  .tray i:nth-child(2) { width: 2.75rem; background: var(--pink); transform: rotate(-3deg); }
  .tray i:nth-child(3) { width: 1.5rem; background: var(--white); }
  .turn { display: grid; gap: 1.5rem; padding-top: 3.5rem; }
  .big-chalk { font: 700 clamp(4.5rem, 23vw, 12rem)/0.8 var(--chalk); color: var(--lime); white-space: nowrap; }
  .turn div { display: grid; gap: 1.25rem; justify-items: start; font-size: 1.125rem; }
  .bottom nav { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.5rem; padding-block: 3rem 1.5rem; }
  .bottom nav p { color: var(--muted); }
  .bottom ul { list-style: none; }
  .bottom nav a { display: inline-flex; align-items: center; min-width: 2.75rem; min-height: 2.75rem; font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
  .bottom .write { grid-column: 1 / -1; }
  .bottom .small { padding-top: 1.5rem; border-top: 1px solid #454b52; color: var(--muted); font-size: 0.9375rem; }
  .slim nav { padding-top: 2rem; }

  @media (min-width: 54rem) {
    .w { padding-inline: 2.5rem; }
    .top .wide { display: flex !important; }
    .doc-top { padding-block: 4rem; }
    .doc { grid-template-columns: 14rem minmax(0, 1fr); padding-block: 3rem 6rem; }
    .toc { display: block; position: sticky; top: 5rem; align-self: start; }
    .layout { grid-template-columns: minmax(0, 27rem) minmax(0, 1fr); gap: 4rem; padding-block: 3rem; }
    .tip { padding: 2.5rem; }
    .turn { grid-template-columns: 7fr 5fr; gap: 4rem; align-items: end; padding-top: 5.5rem; }
    .bottom nav { grid-template-columns: 1fr 1fr 2fr; padding-top: 4rem; }
    .bottom .write { grid-column: auto; }
    .slim nav { padding-top: 2.5rem; }
    .words > div { grid-template-columns: repeat(4, 1fr); }
  }
  /* A phone keeps :hover after a tap, so only a real pointer gets it. */
  @media (hover: hover) {
    button:hover, .button:hover { background: var(--lime); color: var(--ink); }
    .dark .button:hover { background: var(--white); }
    .seg label:hover input:not(:checked) + span, .picks label:hover input:not(:checked) + span { text-decoration: underline; }
    .top nav a:not(.button):hover, .bottom nav a:hover, .wordmark:hover { text-decoration: underline; }
  }
  /* Motion: only movement and fading, only for people who haven't asked for less,
     and nothing stays hidden where the browser can't run it. */
  @view-transition { navigation: auto; }
  @keyframes rise { from { opacity: 0.15; translate: 0 1.75rem; } }
  @keyframes chalk-in { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 -1rem 0 0); } }
  @keyframes drop { from { opacity: 0; translate: 0 -2.5rem; } }
  @media (prefers-reduced-motion: no-preference) {
    button, .button { transition: background-color var(--ease), color var(--ease), translate var(--ease), box-shadow var(--ease); }
    .way, .results > div { animation: rise 320ms cubic-bezier(0.2, 0.8, 0.2, 1) both; }
    @supports (animation-timeline: view()) {
      .band h2, .band .plan, .band .results, .band .con, .band details, .says li, .turn div, .bottom nav > div {
        animation: rise linear both; animation-timeline: view(); animation-range: entry 0% entry 55%;
      }
      .big-chalk { justify-self: start; animation: chalk-in linear both; animation-timeline: view(); animation-range: entry 0% entry 100%; }
      .tray i { animation: drop linear both; animation-timeline: view(); animation-range: entry 0% entry 100%; }
    }
    @supports (interpolate-size: allow-keywords) {
      :root { interpolate-size: allow-keywords; }
      details::details-content { block-size: 0; overflow: clip; transition: block-size 260ms ease, content-visibility 260ms allow-discrete; }
      details[open]::details-content { block-size: auto; }
    }
  }
  @media (hover: hover) and (prefers-reduced-motion: no-preference) {
    button:hover, .button:hover { translate: 0 -2px; box-shadow: 0 6px 14px rgba(0, 0, 0, 0.18); }
  }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; } }
`;

// The one place request or database text becomes HTML. Everything that comes
// from outside this file goes through here, in both text and attribute
// positions, so a crafted group name can't inject markup.
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

// A whole document. `body` is everything inside <body>; only our own markup
// goes in it. `head` and `style` are for the website's own pages (src/site/):
// a page that gives no `head` isn't meant for a search engine, so it says so.
// `connectTo` is one more address the page's script may call.
export function page(title: string, body: string, script = "", status = 200, { head = "", style = "", connectTo = "" } = {}): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
${head || '<meta name="robots" content="noindex">'}
<link rel="icon" type="image/svg+xml" href="${ICON_PATH}">
<link rel="preload" href="/fonts/onest.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/unbounded.woff2" as="font" type="font/woff2" crossorigin>
<style>${STYLE}${style}</style>
</head>
<body>
${body}
${script ? `<script>${script}</script>` : ""}
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Only our own inline script and style run, and the page can't be framed.
      "content-security-policy":
        `default-src 'none'; img-src 'self'; font-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'${connectTo && ` ${connectTo}`}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "cache-control": "no-store",
    },
  });
}

// The sign-in and consent pages: the step first, a tip beside or below it.
// `doing` is the line in the header, so it has to be escaped by the caller.
export function authPage(title: string, doing: string, body: string, tip: string, script: string): Response {
  return page(
    title,
    `${slimHeader(doing)}
<main class="layout" id="main">
  <div>
${body}
  </div>
${tip}
</main>
${siteFooter(true)}`,
    script,
  );
}

export function redirectTo(location: string, status = 303): Response {
  return new Response(null, { status, headers: { location } });
}
