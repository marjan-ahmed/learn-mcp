import { getAuth } from "./index";
import { findOrganization } from "./invitations";
import { escapeHtml, page } from "./page-shell";

// The two pages a person sees while connecting the server from Claude or
// ChatGPT. Better Auth's OAuth server sends the browser here:
//   /sign-in  when nobody is signed in yet
//   /consent  to approve the AI app the first time it connects
// Both pages get a signed copy of the authorization request in their query
// string. They send it back as `oauth_query`, and Better Auth answers with the
// URL to go to next, so the pages need no OAuth logic of their own.
//
// /sign-in also works without an OAuth request when it is given `?next=`, which
// is how a person signs in before accepting an invitation (accept-invitation.ts)
// or before choosing a company (select-company.ts). `next` is checked to be a
// path on this server, never another site.
//
// The look and the HTML safety rules live in page-shell.ts.

// Shared by both pages: POST JSON to a Better Auth route with the signed
// query, then follow the URL it returns. While a request is out, the buttons
// are disabled so a double click can't send it twice. With `next` and no OAuth
// query, the page is a plain sign-in and goes to `next` when it succeeds.
const POST_AND_FOLLOW = `
  const params = new URLSearchParams(location.search);
  const rawNext = params.get("next") || "";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "";
  const oauthQuery = next ? "" : location.search.slice(1);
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
    if (!oauthQuery && !next) {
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
        body: JSON.stringify(oauthQuery ? { ...body, oauth_query: oauthQuery } : body),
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
    if (next) { location.href = next; return true; }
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
  const lede = document.getElementById("lede");

  // "/sign-in?next=/accept-invitation?..." is a plain browser sign-in for a
  // person who already has an invitation, not the AI app's OAuth flow.
  const invited = Boolean(next);
  if (invited) lede.textContent = "Sign in with the email address the invitation was sent to.";

  // Switching modes changes the fields, the button and the heading together,
  // so the page always says exactly what Continue will do.
  function applyMode() {
    const creating = form.elements.mode.value === "sign-up";
    nameField.hidden = !creating;
    nameInput.required = creating;
    passwordInput.autocomplete = creating ? "new-password" : "current-password";
    heading.textContent = creating
      ? "Create your Stockroom account"
      : invited ? "Sign in to accept your invitation" : "Sign in to your sales data";
    submit.textContent = creating ? "Create account" : "Sign in";
    submit.dataset.busy = creating ? "Creating account…" : "Signing in…";
    showError("");
  }
  form.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener("change", applyMode));
  applyMode();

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
    await postAndFollow("/sign-in/sso", { email: emailInput.value.trim(), callbackURL: next || "/" });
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

// One line of the consent list: what the app may do, then the detail. The
// hidden ": " keeps the two apart when the text is read aloud or copied
// ("Read your company's sales: customers, …"), while the page shows them in
// two columns.
const permission = (label: string, detail: string) =>
  `      <li><b>${label}</b><span><span class="sr">: </span>${detail}</span></li>`;

// The company the token will be for: the session's active company, chosen at
// sign-in (or on the company picker). consentReferenceId seals this same
// company into the token, so the page names exactly what the app will reach.
async function activeCompanyName(request: Request): Promise<string | null> {
  try {
    const session = await getAuth().api.getSession({ headers: request.headers });
    const orgId = session?.session.activeOrganizationId;
    if (!orgId) return null;
    return (await findOrganization(orgId))?.name ?? null;
  } catch {
    // The page still works without the name; the token is decided server-side.
    return null;
  }
}

export async function consentPage(request: Request): Promise<Response> {
  const company = await activeCompanyName(request);
  const where = company ? `inside <b>${escapeHtml(company)}</b>` : "inside your company";
  return page(
    "Allow access to your Stockroom sales data?",
    `    <h1 class="label-face"><span class="app" id="client">An app</span><br>wants to use your sales data</h1>
    <p class="lede">It will act as you, ${where}, until you disconnect it. It can't reach any other company.</p>
    <ul class="slip">
${permission("Read your company's sales", "customers, products, orders and summaries")}
${permission("Record new orders", "only when you ask, at catalog prices")}
${permission("Describe how the data is stored", "tables and keys")}
${permission("See your companies and settings", "and, for admins, manage settings and people")}
${permission("Start reports and imports", "within your company's plan, which also limits calls each month")}
${permission("Show your plan and usage", "and, for owners and admins, open Stripe's own page to upgrade")}
    </ul>
    <p class="scopes">Permissions requested: <code id="scopes">the defaults</code></p>
    <div class="actions">
      <button class="primary" id="allow" type="button" data-busy="Allowing…">Allow</button>
      <button id="deny" type="button" data-busy="Denying…">Deny</button>
    </div>
    <p id="error" class="error" role="alert" aria-live="assertive"></p>
    <p class="foot">Deny sends you back to the app without giving it access.</p>`,
    `${POST_AND_FOLLOW}
  // POST_AND_FOLLOW already declares \`params\` (the page's own query). Its
  // scripts share one scope, so this one needs a different name: declaring
  // \`params\` twice is a SyntaxError that stops the whole script, and then
  // Allow and Deny do nothing.
  const request = new URLSearchParams(oauthQuery);
  // With CIMD the client ID is the app's own URL, so its host names the app
  // (for example chatgpt.com). Shown with textContent: never as HTML.
  let client = request.get("client_id") || "An app";
  try { client = new URL(client).host; } catch {}
  document.getElementById("client").textContent = client.slice(0, 80);
  document.getElementById("scopes").textContent = request.get("scope") || "the defaults";
  document.getElementById("allow").addEventListener("click", () => postAndFollow("/oauth2/consent", { accept: true }));
  document.getElementById("deny").addEventListener("click", () => postAndFollow("/oauth2/consent", { accept: false }));`,
  );
}
