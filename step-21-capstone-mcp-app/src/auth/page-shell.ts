// The shared look and safety rules for every page this server shows a person:
// the website, /sign-in and /consent.
//
// Plain HTML with a little inline script: no framework, nothing to build, and
// nothing loaded from any other site (the two fonts come from this Worker), so
// the strict content security policy below can stay strict. Values that come from
// the database go through escapeHtml before they are put in the page, and
// scripts read form values rather than markup.
//
// The look: a student's notebook (ruled paper, a red margin, handwritten notes)
// with one bright colour for each subject.

import { ICON_PATH, siteFooter, siteHeader } from "./layout";

const STYLE = `
  @font-face { font-family: "Lexend"; src: url(/fonts/lexend.woff2) format("woff2"); font-weight: 400 700; font-display: swap; }
  @font-face { font-family: "Caveat"; src: url(/fonts/caveat.woff2) format("woff2"); font-weight: 600; font-display: swap; }
  :root {
    --bg: #fdfdfb; --rule: #e1ebf8; --card: #ffffff; --ink: #1c2a5e; --muted: #4d5880; --line: #c9d5ee;
    --blue: #2741c9; --on-blue: #ffffff; --red: #c2334d; --edge: #1c2a5e;
    --mark: #fff08a; --sun: #ffd23f; --coral: #ff9a78; --leaf: #6fdca6; --sky: #9bd0ff; --dark: #14142b;
    --danger: #a8231c; --danger-bg: #fbe9e7;
    /* Light only: the notebook looks the same whatever the device is set to. */
    color-scheme: light;
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; scroll-behavior: smooth; }
  body {
    margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column;
    color: var(--ink); background: var(--bg) repeating-linear-gradient(transparent 0 31px, var(--rule) 31px 32px);
    font: 1rem/1.6 "Lexend", system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  @media (min-width: 80rem) { body::before { content: ""; position: fixed; z-index: -1; top: 0; bottom: 0; left: 3rem; width: 2px; background: var(--red); opacity: 0.7; } }
  h1, h2, h3 { text-wrap: balance; letter-spacing: -0.02em; }
  h1 { font-size: clamp(2rem, 4.5vw, 2.75rem); line-height: 1.18; margin: 0 0 1rem; }
  h2 { font-size: clamp(1.6rem, 3vw, 2.1rem); line-height: 1.2; margin: 0 0 1.25rem; }
  h3 { font-size: 1.15rem; line-height: 1.35; margin: 0 0 0.4rem; }
  p { margin: 0 0 1rem; }
  a { color: inherit; text-underline-offset: 0.2em; }
  .lede { color: var(--muted); font-size: 1.1rem; }
  .nowrap { white-space: nowrap; }
  .hand, .cite, .slate .own { font-family: "Caveat", "Segoe Print", cursive; font-weight: 600; font-size: 1.45rem; line-height: 1.25; color: var(--red); }
  mark { color: var(--dark); background: var(--mark); padding: 0 0.15em; border-radius: 0.2em; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
  a:focus-visible, summary:focus-visible, button:focus-visible, .words input:focus-visible + span, .tabs input:focus-visible + span, .mode input:focus-visible + span, .field input:focus-visible { outline: 3px solid var(--blue); outline-offset: 3px; }
  .bar { width: 100%; max-width: 72rem; margin: 0 auto; padding-inline: clamp(1rem, 4vw, 2rem); }
  .wordmark { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; font-size: 1.4rem; font-weight: 700; letter-spacing: -0.02em; text-decoration: none; margin: 0; }
  .wordmark i { width: 1.6rem; height: 1.35rem; border-radius: 0.3rem; border: 0.2rem solid #b9814a; background: #24313d; box-shadow: inset 0 0.35rem 0 -0.25rem #f4f7f2; }

  /* Header. */
  .top .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; column-gap: 1rem; padding-block: 0.75rem; }
  .top nav { display: flex; flex-wrap: wrap; align-items: center; column-gap: clamp(0.9rem, 3vw, 2rem); font-size: 0.95rem; }
  .top nav a { display: inline-flex; align-items: center; min-height: 2.75rem; text-decoration: none; }
  .top nav a:hover { text-decoration: underline; }
  .top nav .cta { border: 2px solid var(--edge); border-radius: 8px; padding-inline: 1rem; font-weight: 700; background: var(--card); }

  /* Buttons. */
  button, a.button {
    font: inherit; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.7rem;
    min-height: 3rem; padding: 0.65rem 1.4rem; border-radius: 8px; border: 2px solid var(--edge); background: var(--card); color: var(--ink); text-decoration: none; transition: transform 160ms, box-shadow 160ms;
  }
  button { flex: 1 1 8rem; }
  button.primary, a.button.primary { background: var(--blue); border-color: var(--blue); color: var(--on-blue); }
  button:hover, a.button:hover { transform: translate(-2px, -2px); box-shadow: 4px 4px 0 var(--edge); }
  button svg { width: 1.25rem; height: 1.25rem; flex: none; }
  button[disabled] { cursor: progress; opacity: 0.65; transform: none; box-shadow: none; }
  .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.25rem; }

  /* The website. The claim on the left, a page of the product on the right. */
  .board { padding-block: clamp(1.5rem, 5vw, 4rem); }
  .hero { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2.5rem; align-items: start; }
  @media (min-width: 60rem) { .hero { grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 3.5rem; } }
  .hero h1 { font-size: clamp(2rem, 3.6vw, 2.85rem); }
  .hero .lede { font-size: 1.15rem; margin-bottom: 1.75rem; }
  .hero a.button { padding-inline: 1.75rem; }
  .hero .hand { margin: 1.5rem 0 0; transform: rotate(-2deg); }
  .window { background: var(--card); border: 2px solid var(--edge); border-radius: 8px; box-shadow: 10px 10px 0 var(--edge); overflow: hidden; margin-right: 10px; }
  .tabs { display: flex; flex-wrap: wrap; margin: 0; padding: 0 0.5rem; border: 0; border-bottom: 2px dashed var(--line); min-width: 0; }
  .tabs legend, .words legend, .mode legend { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .tabs label, .words label, .mode label { position: relative; cursor: pointer; }
  .tabs input, .words input, .mode input { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .tabs span { display: flex; align-items: center; min-height: 3rem; padding: 0 0.6rem; border-bottom: 3px solid transparent; font-size: 0.875rem; color: var(--muted); }
  .tabs input:checked + span { color: var(--ink); border-bottom-color: var(--red); font-weight: 700; }
  .case { display: none; min-height: 19rem; padding: clamp(1rem, 3vw, 1.5rem); }
  .window:has(#c-cited:checked) .c-cited, .window:has(#c-mistake:checked) .c-mistake, .window:has(#c-missing:checked) .c-missing { display: block; }
  .you { font-weight: 500; }
  .cite { margin: 0; }
  .note { color: var(--muted); font-size: 0.85rem; margin: 1.25rem 0 0; }

  .site { flex: 1; width: 100%; max-width: 72rem; margin: 0 auto; padding: 0 clamp(1rem, 4vw, 2rem); }
  .site > section { padding-block: clamp(2.5rem, 6vw, 4.5rem); }
  /* The name: a school slate in its wooden frame, written on in chalk. */
  .name { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2rem; align-items: center; scroll-margin-top: 1rem; }
  @media (min-width: 52rem) { .name { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 4rem; } }
  .name p { color: var(--muted); }
  .chalk { background: #24313d; border: 0.9rem solid #b9814a; border-radius: 14px; box-shadow: 10px 10px 0 var(--edge); padding: 1.5rem clamp(1rem, 4vw, 2rem); margin-right: 10px; transform: rotate(-1.5deg); }
  .chalk p { margin: 0; font: 600 clamp(1.5rem, 3vw, 2rem)/1.4 "Caveat", "Segoe Print", cursive; color: #f4f7f2; }
  .chalk p + p { margin-top: 0.75rem; }
  .chalk p:last-child { color: var(--sun); }
  .subjects ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 1rem; }
  .subjects li { display: flex; flex-direction: column; justify-content: space-between; gap: 2rem; min-height: 10rem; padding: 1.25rem; border-radius: 18px; color: var(--dark); background: var(--sun); }
  .subjects li:nth-child(2) { background: var(--coral); }
  .subjects li:nth-child(3) { background: var(--leaf); }
  .subjects li:nth-child(4) { background: var(--sky); }
  .subjects b { font-size: 1.4rem; letter-spacing: -0.02em; }
  .subjects span { font-size: 0.875rem; font-weight: 500; }
  .how { scroll-margin-top: 1rem; }
  .how ol { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2rem; counter-reset: step; }
  @media (min-width: 52rem) { .how ol { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  .how li { counter-increment: step; }
  .how li::before { content: counter(step); display: grid; place-items: center; width: 2.75rem; height: 2.75rem; margin-bottom: 0.9rem; border-radius: 50%; background: var(--sun); color: var(--dark); border: 2px solid var(--edge); font-weight: 700; }
  .how li:nth-child(2)::before { background: var(--coral); }
  .how li:nth-child(3)::before { background: var(--leaf); }
  .how p { color: var(--muted); margin: 0; }
  .faq { display: grid; grid-template-columns: minmax(0, 1fr); column-gap: 3rem; align-items: start; }
  @media (min-width: 52rem) { .faq { grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); } }
  details { border-bottom: 2px dashed var(--line); }
  summary { cursor: pointer; font-weight: 700; min-height: 3.25rem; padding-block: 0.85rem; }
  details p { color: var(--muted); }

  /* Documents: the sections listed beside the text. */
  .doc { display: grid; grid-template-columns: minmax(0, 1fr); column-gap: 4rem; align-content: start; padding-block: clamp(2rem, 5vw, 4rem); }
  .doc > header { grid-column: 1 / -1; }
  .toc { display: flex; flex-wrap: wrap; column-gap: 1.25rem; margin-bottom: 1rem; font-size: 0.9rem; }
  .toc a { display: flex; align-items: center; min-height: 2.75rem; color: var(--muted); text-decoration: none; }
  .toc a:hover { color: var(--ink); text-decoration: underline; }
  .text { max-width: 44rem; min-width: 0; background: var(--card); border: 2px solid var(--line); border-radius: 8px; padding: clamp(1rem, 4vw, 2.25rem); }
  @media (min-width: 60rem) { .doc { grid-template-columns: 14rem minmax(0, 1fr); } .toc { display: block; position: sticky; top: 1.5rem; align-self: start; } }
  .text h2 { font-size: 1.3rem; margin: 2.25rem 0 0.75rem; scroll-margin-top: 1rem; }
  .text h2:first-child { margin-top: 0; }
  .text li { margin-bottom: 0.35rem; }
  .text code { font-size: 0.9em; overflow-wrap: anywhere; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 0.1rem 0.35rem; }
  .text table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
  .text th, .text td { text-align: left; vertical-align: top; padding: 0.6rem 0.5rem 0.6rem 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }

  /* Sign in and consent: a page to write on, and a colour card beside it. */
  .layout { flex: 1; width: 100%; max-width: 68rem; margin: 0 auto; padding: clamp(1rem, 4vw, 3rem) clamp(1rem, 4vw, 2rem) 3rem; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2rem; align-content: center; align-items: start; }
  @media (min-width: 60rem) { .layout { grid-template-columns: minmax(0, 27rem) minmax(0, 1fr); gap: 3rem; } }
  .layout > * { min-width: 0; }
  .layout > div { background: var(--card); border: 2px solid var(--edge); border-radius: 8px; box-shadow: 10px 10px 0 var(--edge); padding: clamp(1.25rem, 4vw, 2rem); margin-right: 10px; }
  [hidden] { display: none !important; }
  fieldset { min-width: 0; }
  .or { display: flex; align-items: center; gap: 0.75rem; margin: 1.25rem 0 0.75rem; color: var(--muted); font-size: 0.875rem; }
  .or::before, .or::after { content: ""; flex: 1; border-top: 2px dashed var(--line); }
  .mode { display: flex; gap: 1.5rem; margin: 0; padding: 0; border: 0; border-bottom: 2px dashed var(--line); }
  .mode span { display: flex; align-items: center; min-height: 2.75rem; border-bottom: 3px solid transparent; color: var(--muted); }
  .mode input:checked + span { color: var(--ink); border-bottom-color: var(--red); font-weight: 700; }
  .field { display: block; margin-top: 0.9rem; }
  .field span { display: block; font-size: 0.875rem; font-weight: 500; margin-bottom: 0.3rem; }
  .field input { width: 100%; min-height: 3rem; font: inherit; color: var(--ink); background: var(--bg); border: 2px solid var(--line); border-radius: 8px; padding: 0.6rem 0.85rem; }
  .hint { color: var(--muted); font-size: 0.85rem; margin: 0.4rem 0 0; }
  .error { margin: 1rem 0 0; padding: 0.7rem 0.9rem; border-radius: 8px; background: var(--danger-bg); color: var(--danger); font-weight: 500; }
  .error:empty { display: none; }
  .foot { color: var(--muted); font-size: 0.8rem; margin: 1.25rem 0 0; }
  .app { display: block; word-break: break-word; }
  .picks { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 1.25rem 0 0; padding: 0; border: 0; }
  .picks legend { font-weight: 700; margin-bottom: 0.6rem; padding: 0; }
  .picks label { position: relative; cursor: pointer; }
  .picks input { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .picks span { display: flex; align-items: center; gap: 0.35rem; min-height: 2.75rem; padding: 0 0.9rem; border: 2px solid var(--line); border-radius: 999px; font-size: 0.9rem; }
  .picks small { color: var(--muted); }
  .picks input:checked + span { background: var(--sun); border-color: var(--edge); color: var(--dark); font-weight: 500; }
  .picks input:checked + span::before { content: "✓"; }
  .picks input:checked + span small { color: var(--dark); }
  .picks input:focus-visible + span { outline: 3px solid var(--blue); outline-offset: 3px; }
  .slip { list-style: none; margin: 1.25rem 0 0; padding: 0; }
  .slip li { padding: 0.7rem 0; }
  .slip li + li { border-top: 2px dashed var(--line); }
  .slip b, .slip span { display: block; }
  .slip span { color: var(--muted); font-size: 0.875rem; }
  /* Read by screen readers and kept when text is copied, but not shown. */
  .sr, .slip span .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .scopes { color: var(--muted); font-size: 0.8rem; margin: 0.75rem 0 0; }
  .scopes code { word-break: break-all; }

  /* The colour card: each command word has its own colour. */
  .slate { color: var(--dark); background: var(--sun); border-radius: 24px; padding: clamp(1.25rem, 4vw, 2.5rem); }
  .slate:has(#w-state:checked) { background: var(--sky); }
  .slate:has(#w-define:checked) { background: var(--leaf); }
  .slate:has(#w-calculate:checked) { background: var(--coral); }
  .words { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 1.25rem 0 1.5rem; padding: 0; border: 0; }
  .words span { display: flex; align-items: center; min-height: 2.75rem; padding: 0 1.1rem; border: 2px solid var(--dark); border-radius: 999px; font-weight: 500; }
  .words input:checked + span { background: var(--dark); color: #ffffff; }
  .words input:focus-visible + span { outline-color: var(--dark); }
  .answer { display: none; min-height: 12rem; }
  .slate:has(#w-state:checked) .a-state, .slate:has(#w-define:checked) .a-define, .slate:has(#w-calculate:checked) .a-calculate, .slate:has(#w-explain:checked) .a-explain { display: block; }
  .slate .asks { font-size: 1.15rem; font-weight: 700; }
  .slate .q { font-weight: 500; margin-bottom: 0.5rem; }
  .q em { font-style: normal; text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: 0.2em; }
  .steps span { display: block; font-size: 1.2rem; font-variant-numeric: tabular-nums; }
  .slate .own { color: var(--dark); margin: 1.25rem 0 0; }
  .asklist { list-style: none; margin: 1.25rem 0 1.5rem; padding: 0; display: grid; gap: 0.75rem; }
  .asklist li { background: #ffffff; border-radius: 12px; padding: 0.8rem 1rem; }

  /* Footer. */
  .bottom { border-top: 2px solid var(--line); background: var(--card); color: var(--muted); padding-block: 1.5rem; margin-top: auto; font-size: 0.875rem; }
  .bottom > div.bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.5rem 1.5rem; }
  .bottom .wordmark { color: var(--ink); }
  .bottom nav { display: flex; flex-wrap: wrap; column-gap: 1.5rem; overflow-wrap: anywhere; }
  .bottom nav a { display: inline-flex; align-items: center; min-height: 2.75rem; }
  .bottom .small { font-size: 0.75rem; margin: 1rem auto 0; }

  @media (prefers-reduced-motion: reduce) { * { transition: none !important; scroll-behavior: auto !important; } }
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
// goes in it.
export function page(title: string, body: string, script = "", status = 200): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/svg+xml" href="${ICON_PATH}">
<style>${STYLE}</style>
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
        "default-src 'none'; img-src 'self'; font-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "cache-control": "no-store",
    },
  });
}

// The sign-in and consent pages: the step on the left, a panel beside it.
export function authPage(title: string, body: string, board: string, script: string): Response {
  return page(
    title,
    `${siteHeader(true)}
<main class="layout">
  <div>
${body}
  </div>
${board}
</main>
${siteFooter(true)}`,
    script,
  );
}

export function redirectTo(location: string, status = 303): Response {
  return new Response(null, { status, headers: { location } });
}
