// The two pages a person sees while connecting the server from Claude or
// ChatGPT. Better Auth's OAuth server sends the browser here:
//   /sign-in  when nobody is signed in yet
//   /consent  to approve the AI app the first time it connects
// Both pages get a signed copy of the authorization request in their query
// string. They send it back as `oauth_query`, and Better Auth answers with the
// URL to go to next, so the pages need no OAuth logic of their own.
//
// Plain HTML with a little inline script: no framework, nothing to build, and
// nothing loaded from anywhere else (no fonts, images or scripts), so the
// strict content security policy below can stay strict.
// Nothing from the URL or the server's replies is ever written into the HTML;
// the script reads it and shows it with textContent, so a crafted link can't
// inject markup.
//
// The look: each page is a stock tag hanging from a string, the kind clipped
// to a shelf in a stockroom. System fonts only (Bahnschrift on Windows, DIN on
// Apple devices) for the condensed, warehouse-label headings.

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

  /* The consent page: what the app may do, as the lines of a slip. */
  .app { font-size: 1.85rem; word-break: break-word; }
  .slip { list-style: none; margin: 1.25rem 0 0.75rem; padding: 0; border-top: 1px solid var(--rule); }
  .slip li { display: grid; grid-template-columns: 1fr auto; gap: 1rem; align-items: baseline;
    padding: 0.7rem 0; border-bottom: 1px solid var(--rule); }
  .slip b { font-weight: 600; }
  .slip span { color: var(--muted); font-size: 0.9rem; text-align: right; }
  .scopes { color: var(--muted); font-size: 0.85rem; }
  .scopes code { font-size: 0.85rem; word-break: break-all; }
  .foot { color: var(--muted); font-size: 0.85rem; margin: 1.25rem 0 0; }

  @media (max-width: 26rem) {
    .tag { padding: 2.5rem 1.15rem 1.25rem; }
    h1, .app { font-size: 1.55rem; }
    .brand small { display: none; }
  }
`;

function page(title: string, body: string, script: string): Response {
  // title and body are fixed strings from this file: nothing from the request.
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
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
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Only our own inline script and style run, and the page can't be framed.
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "cache-control": "no-store",
    },
  });
}

// Shared by both pages: POST JSON to a Better Auth route with the signed
// query, then follow the URL it returns. While a request is out, the buttons
// are disabled so a double click can't send it twice.
const POST_AND_FOLLOW = `
  const oauthQuery = location.search.slice(1);
  const errorBox = document.getElementById("error");
  function showError(message) { errorBox.textContent = message; }
  function setBusy(busy) {
    document.querySelectorAll("button").forEach((b) => {
      b.disabled = busy;
      if (busy) { b.dataset.label = b.textContent; if (b.dataset.busy) b.textContent = b.dataset.busy; }
      else if (b.dataset.label) b.textContent = b.dataset.label;
    });
  }
  async function postAndFollow(path, body) {
    showError("");
    if (!oauthQuery) {
      showError("This page needs a sign-in request from your AI app. Go back to Claude or ChatGPT and connect Stockroom again.");
      return false;
    }
    setBusy(true);
    let res, data = {};
    try {
      res = await fetch("/api/auth" + path, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
      });
      data = await res.json().catch(() => ({}));
    } catch {
      setBusy(false);
      showError("Couldn't reach Stockroom. Check your connection and try again.");
      return false;
    }
    if (!res.ok) {
      setBusy(false);
      showError(data.message || data.error_description || data.error || "Something went wrong (error " + res.status + "). Try again.");
      return false;
    }
    if (data.url) { location.href = data.url; return true; }
    setBusy(false);
    showError("You're signed in, but there's no sign-in request to continue. Go back to Claude or ChatGPT and connect Stockroom again.");
    return false;
  }
`;

export function signInPage(): Response {
  return page(
    "Sign in to Stockroom",
    `    <h1 class="label-face" id="heading">Sign in to your sales data</h1>
    <p class="lede" id="lede">Connect your Stockroom sales data to Claude or ChatGPT.</p>
    <form id="form" novalidate>
      <fieldset class="switch">
        <legend>Do you have an account?</legend>
        <label><input type="radio" name="mode" value="sign-in" checked> Sign in</label>
        <label><input type="radio" name="mode" value="sign-up"> Create account</label>
      </fieldset>
      <label class="field" id="name-field" hidden>
        <span>Your name</span>
        <input name="name" autocomplete="name" maxlength="100">
      </label>
      <label class="field">
        <span>Work email</span>
        <input name="email" type="email" autocomplete="email" inputmode="email" required>
      </label>
      <label class="field">
        <span>Password</span>
        <input name="password" type="password" autocomplete="current-password" minlength="8" required aria-describedby="pw-hint">
        <small class="hint" id="pw-hint">At least 8 characters.</small>
      </label>
      <div class="actions">
        <button class="primary" type="submit" id="submit" data-busy="Signing in…">Sign in</button>
        <button type="button" id="sso" data-busy="Finding your company…">Sign in with your company (SSO)</button>
      </div>
      <small class="hint">Your company uses single sign-on? Enter your work email and choose Sign in with your company. No password needed here.</small>
      <p id="error" class="error" role="alert" aria-live="assertive"></p>
    </form>
    <p class="foot" id="foot">A new account comes with a company of its own. You can invite your team later.</p>`,
    `${POST_AND_FOLLOW}
  const form = document.getElementById("form");
  const nameField = document.getElementById("name-field");
  const nameInput = form.elements.name, emailInput = form.elements.email, passwordInput = form.elements.password;
  const submit = document.getElementById("submit");
  const heading = document.getElementById("heading");

  // Switching modes changes the fields, the button and the heading together,
  // so the page always says exactly what Continue will do.
  function applyMode() {
    const creating = form.elements.mode.value === "sign-up";
    nameField.hidden = !creating;
    nameInput.required = creating;
    passwordInput.autocomplete = creating ? "new-password" : "current-password";
    heading.textContent = creating ? "Create your Stockroom account" : "Sign in to your sales data";
    submit.textContent = creating ? "Create account" : "Sign in";
    submit.dataset.busy = creating ? "Creating account…" : "Signing in…";
    showError("");
  }
  form.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener("change", applyMode));

  // Check the fields here so the message is specific and points at the field.
  function check() {
    [nameInput, emailInput, passwordInput].forEach((i) => i.removeAttribute("aria-invalid"));
    const bad = (input, message) => { input.setAttribute("aria-invalid", "true"); input.focus(); showError(message); return false; };
    if (nameInput.required && !nameInput.value.trim()) return bad(nameInput, "Enter your name to create an account.");
    if (!emailInput.value.trim() || !emailInput.validity.valid) return bad(emailInput, "Enter a valid email address, like sam@yourcompany.com.");
    if (passwordInput.value.length < 8) return bad(passwordInput, "Your password needs at least 8 characters.");
    return true;
  }

  // Single sign-on: the server finds the company whose verified email domain
  // matches, and sends the browser to that company's sign-in. The signed
  // OAuth request goes along, so after the company sign-in Better Auth comes
  // straight back to the consent page. No password is entered here.
  document.getElementById("sso").addEventListener("click", async () => {
    emailInput.removeAttribute("aria-invalid");
    if (!emailInput.value.trim() || !emailInput.validity.valid) {
      emailInput.setAttribute("aria-invalid", "true");
      emailInput.focus();
      showError("Enter your work email first, so we can find your company's sign-in.");
      return;
    }
    await postAndFollow("/sign-in/sso", { email: emailInput.value.trim(), callbackURL: "/" });
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!check()) return;
    const email = emailInput.value.trim(), password = passwordInput.value, name = nameInput.value.trim();
    if (form.elements.mode.value === "sign-up") await postAndFollow("/sign-up/email", { email, password, name });
    else await postAndFollow("/sign-in/email", { email, password });
  });`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access to your Stockroom sales data?",
    `    <h1 class="label-face"><span class="app" id="client">An app</span><br>wants to read your sales data</h1>
    <p class="lede">It will act as you, inside your company, until you disconnect it.</p>
    <ul class="slip">
      <li><b>Read your company's sales</b><span>customers, products, orders</span></li>
      <li><b>Describe how the data is stored</b><span>tables and keys</span></li>
      <li><b>See your company's members</b><span>admins only</span></li>
    </ul>
    <p class="scopes">Permissions requested: <code id="scopes"></code></p>
    <div class="actions">
      <button class="primary" id="allow" type="button" data-busy="Allowing…">Allow</button>
      <button id="deny" type="button" data-busy="Denying…">Deny</button>
    </div>
    <p id="error" class="error" role="alert" aria-live="assertive"></p>
    <p class="foot">Deny sends you back to the app without giving it access.</p>`,
    `${POST_AND_FOLLOW}
  const params = new URLSearchParams(oauthQuery);
  // With CIMD the client ID is the app's own URL, so its host names the app
  // (for example chatgpt.com). Shown with textContent: never as HTML.
  let client = params.get("client_id") || "An app";
  try { client = new URL(client).host; } catch {}
  document.getElementById("client").textContent = client.slice(0, 80);
  document.getElementById("scopes").textContent = params.get("scope") || "the defaults";
  document.getElementById("allow").addEventListener("click", () => postAndFollow("/oauth2/consent", { accept: true }));
  document.getElementById("deny").addEventListener("click", () => postAndFollow("/oauth2/consent", { accept: false }));`,
  );
}
