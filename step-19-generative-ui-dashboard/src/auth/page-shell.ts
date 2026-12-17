// The shared look and safety rules for the pages this server shows a person:
// /sign-in, /consent, /select-company and /accept-invitation.
//
// Plain HTML with a little inline script: no framework, nothing to build, and
// nothing loaded from anywhere else (no fonts, images or scripts), so the
// strict content security policy below can stay strict. Values that come from
// the database (a company name, an email address) go through escapeHtml before
// they are put in the page, and scripts read form values rather than markup.
//
// The look: a stock tag hanging from a string, the kind clipped to a shelf in a
// stockroom. System fonts only (Bahnschrift on Windows, DIN on Apple devices)
// for the condensed, warehouse-label headings.

const STYLE = `
  :root {
    --floor: #c9cec9;        /* concrete floor */
    --tag: #fbfbf7;          /* the paper tag */
    --ink: #1c2b39;          /* label ink */
    --muted: #55626e;
    --rule: #d6dad5;
    --marking: #f2c230;      /* floor-marking yellow, the one loud colour */
    --marking-ink: #1c2b39;
    --danger: #b3261e;
    --danger-bg: #fbe9e7;
    --string: #8a7a5c;
    color-scheme: light dark;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --floor: #1d2329;
      --tag: #27303a;
      --ink: #e8eae4;
      --muted: #a3adb6;
      --rule: #3a4550;
      --marking: #f2c230;
      --marking-ink: #1c2b39;
      --danger: #ffb4ab;
      --danger-bg: #3d1f1d;
      --string: #6e6553;
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0; min-height: 100vh; min-height: 100dvh;
    background: var(--floor); color: var(--ink);
    font: 1rem/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    display: flex; justify-content: center; align-items: flex-start;
    padding: 0 1rem 3rem;
  }
  .label-face {
    font-family: Bahnschrift, "DIN Alternate", "DIN Condensed", "Arial Narrow", system-ui, sans-serif;
    font-stretch: condensed;
  }

  /* The tag hangs from a string at the top of the screen and swings once. */
  .hang {
    width: 100%; max-width: 27rem;
    display: flex; flex-direction: column; align-items: center;
    filter: drop-shadow(0 1px 1px rgb(28 43 57 / 0.18)) drop-shadow(0 12px 22px rgb(28 43 57 / 0.14));
    transform-origin: 50% 0;
    animation: swing 1.1s cubic-bezier(.3,.6,.35,1) both;
  }
  .string { width: 2px; height: clamp(1.5rem, 8vh, 4.5rem); background: var(--string); }
  .tag {
    position: relative; width: 100%;
    background: var(--tag);
    /* Clipped top corners, like a die-cut tag. */
    clip-path: polygon(2.25rem 0, calc(100% - 2.25rem) 0, 100% 2.25rem, 100% 100%, 0 100%, 0 2.25rem);
    padding: 2.75rem 1.75rem 1.75rem;
  }
  /* The punched hole with its metal ring, where the string goes through. */
  .tag::before {
    content: ""; position: absolute; top: 0.85rem; left: 50%;
    width: 1.1rem; height: 1.1rem; margin-left: -0.55rem; border-radius: 50%;
    background: var(--floor); box-shadow: 0 0 0 3px var(--rule);
  }
  @keyframes swing {
    0% { transform: rotate(-3.5deg); }
    45% { transform: rotate(1.6deg); }
    75% { transform: rotate(-0.6deg); }
    100% { transform: rotate(0); }
  }
  @media (prefers-reduced-motion: reduce) { .hang { animation: none; } }

  .brand { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem;
    padding-bottom: 0.9rem; border-bottom: 2px solid var(--ink); }
  .wordmark { font-size: 1.6rem; font-weight: 700; letter-spacing: -0.01em; line-height: 1; }
  .brand small { color: var(--muted); font-size: 0.85rem; }

  h1 { font-size: 1.85rem; font-weight: 600; line-height: 1.1; margin: 1.4rem 0 0.4rem; letter-spacing: -0.01em; }
  p { margin: 0 0 1rem; }
  .lede { color: var(--muted); max-width: 34ch; }

  /* Sign in / Create account switch */
  .switch { display: grid; grid-template-columns: 1fr 1fr; border: 2px solid var(--ink); margin: 1.25rem 0 0.25rem; padding: 0; }
  .switch legend { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .switch label { position: relative; text-align: center; padding: 0.55rem 0.5rem; cursor: pointer; font-weight: 600; }
  .switch input { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
  .switch label:has(input:checked) { background: var(--ink); color: var(--tag); }
  .switch label:has(input:focus-visible) { outline: 3px solid var(--marking); outline-offset: -5px; }

  /* The company picker: one selectable row per company. */
  .companies { list-style: none; margin: 1.25rem 0 0.25rem; padding: 0; border-top: 2px solid var(--ink); }
  .companies li { border-bottom: 1px solid var(--rule); }
  .companies label { display: flex; gap: 0.75rem; padding: 0.85rem 0.25rem; cursor: pointer; align-items: flex-start; }
  .companies input { margin: 0.35rem 0 0; width: 1.05rem; height: 1.05rem; accent-color: var(--ink); flex: none; }
  .companies b { display: block; font-weight: 600; }
  .companies small { display: block; color: var(--muted); font-size: 0.85rem; }

  .field { display: block; margin-top: 1rem; }
  .field span { display: block; font-size: 0.9rem; font-weight: 600; margin-bottom: 0.3rem; }
  .field input {
    width: 100%; font: inherit; color: var(--ink); background: transparent;
    border: 0; border-bottom: 2px solid var(--muted); border-radius: 0;
    padding: 0.45rem 0.1rem;
  }
  .field input:focus { outline: none; border-bottom-color: var(--ink); box-shadow: 0 2px 0 0 var(--marking); }
  .field input[aria-invalid="true"] { border-bottom-color: var(--danger); }
  .hint { display: block; color: var(--muted); font-size: 0.85rem; margin-top: 0.3rem; }
  [hidden] { display: none !important; }

  .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.5rem; }
  button {
    font: inherit; font-weight: 700; font-size: 1.05rem; cursor: pointer;
    padding: 0.8rem 1.4rem; border-radius: 0; min-height: 3rem;
    border: 2px solid var(--ink); background: transparent; color: var(--ink);
    flex: 1 1 8rem;
  }
  button.primary { background: var(--marking); color: var(--marking-ink); border-color: var(--marking); }
  button:hover { filter: brightness(0.95); }
  button:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
  button[disabled] { cursor: progress; opacity: 0.65; }

  .error {
    margin: 1.25rem 0 0; padding: 0.7rem 0.9rem;
    border-left: 4px solid var(--danger); background: var(--danger-bg); color: var(--danger);
    font-weight: 500;
  }
  .error:empty { display: none; }
  .detail { margin: 1.25rem 0 0; padding: 0; border-top: 1px solid var(--rule); }
  .detail div { display: flex; justify-content: space-between; gap: 1rem; padding: 0.65rem 0; border-bottom: 1px solid var(--rule); }
  .detail dt { color: var(--muted); }
  .detail dd { margin: 0; font-weight: 600; text-align: right; word-break: break-word; }

  /* The consent page: what the app may do, as the lines of a slip. */
  .app { font-size: 1.85rem; word-break: break-word; }
  .slip { list-style: none; margin: 1.25rem 0 0.75rem; padding: 0; border-top: 1px solid var(--rule); }
  .slip li { display: grid; grid-template-columns: 1fr auto; gap: 1rem; align-items: baseline;
    padding: 0.7rem 0; border-bottom: 1px solid var(--rule); }
  .slip b { font-weight: 600; }
  .slip span { color: var(--muted); font-size: 0.9rem; text-align: right; }
  /* Read by screen readers and kept when text is copied, but not shown. */
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .scopes { color: var(--muted); font-size: 0.85rem; }
  .scopes code { font-size: 0.85rem; word-break: break-all; }
  .foot { color: var(--muted); font-size: 0.85rem; margin: 1.25rem 0 0; }

  @media (max-width: 26rem) {
    .tag { padding: 2.5rem 1.15rem 1.25rem; }
    h1, .app { font-size: 1.55rem; }
    .brand small { display: none; }
  }
`;

// The one place request or database text becomes HTML. Everything that comes
// from outside this file goes through here, in both text and attribute
// positions, so a crafted company name can't inject markup.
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

export function page(title: string, body: string, script: string, status = 200): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main class="hang">
  <div class="string" aria-hidden="true"></div>
  <div class="tag">
    <div class="brand"><span class="wordmark label-face">Stockroom</span><small>Sales data for your team</small></div>
${body}
  </div>
</main>
<script>${script}</script>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Only our own inline script and style run, and the page can't be framed.
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "cache-control": "no-store",
    },
  });
}

export function redirectTo(location: string, status = 303): Response {
  return new Response(null, { status, headers: { location } });
}
