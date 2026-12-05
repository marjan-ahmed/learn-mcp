// Acme ID's two pages. Deliberately plain: it's a stand-in for a company's
// real sign-in page, so it looks different from Stockroom's.

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; background: #0f2a43; color: #10202f; margin: 0; display: grid; place-items: center; min-height: 100vh; }
  main { background: #fff; border-radius: 10px; padding: 2rem; width: min(24rem, 90vw); box-shadow: 0 10px 30px #0006; }
  .logo { font-weight: 800; letter-spacing: 0.04em; color: #0f2a43; }
  .logo span { color: #e8792b; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  /* label's display:block would otherwise beat the hidden attribute */
  [hidden] { display: none !important; }
  input { width: 100%; box-sizing: border-box; padding: 0.6rem; font: inherit; border: 1px solid #9aa7b4; border-radius: 6px; }
  button { margin-top: 1.25rem; width: 100%; padding: 0.7rem; font: inherit; font-weight: 700; color: #fff; background: #e8792b; border: 0; border-radius: 6px; cursor: pointer; }
  button[disabled] { opacity: 0.6; }
  .note { color: #52606d; font-size: 0.85rem; }
  .error { color: #b42318; min-height: 1.5em; }
</style></head>
<body><main>
<div class="logo">ACME<span>ID</span></div>
${body}
<p class="error" id="error" role="alert"></p>
<p class="note">Acme ID is a pretend company sign-in, for testing Stockroom's single sign-on only.</p>
</main><script>${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "cache-control": "no-store",
    },
  });
}

// Posts with the signed OAuth request, then follows the URL Better Auth returns.
const POST = `
  const oauthQuery = location.search.slice(1);
  const errorBox = document.getElementById("error");
  async function post(path, body) {
    errorBox.textContent = "";
    document.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      const res = await fetch("/api/auth" + path, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error_description || "Error " + res.status);
      if (data.url) { location.href = data.url; return; }
      throw new Error("Signed in, but there is no sign-in request to continue. Start again from Stockroom.");
    } catch (e) {
      errorBox.textContent = e.message;
      document.querySelectorAll("button").forEach((b) => (b.disabled = false));
    }
  }
`;

export function signInPage(emailDomain: string): Response {
  return page(
    "Sign in to Acme",
    `<h1>Sign in with your Acme account</h1>
<form id="form">
  <label>Work email <input name="email" type="email" required autocomplete="email" placeholder="you@${emailDomain}"></label>
  <label>Password <input name="password" type="password" required minlength="8" autocomplete="current-password"></label>
  <label id="name-row" hidden>Your name <input name="name" autocomplete="name"></label>
  <button type="submit" id="go">Sign in</button>
</form>
<p class="note"><a href="#" id="toggle">New at Acme? Create your Acme account</a></p>`,
    `${POST}
  const form = document.getElementById("form");
  let creating = false;
  document.getElementById("toggle").addEventListener("click", (e) => {
    e.preventDefault();
    creating = !creating;
    document.getElementById("name-row").hidden = !creating;
    document.getElementById("go").textContent = creating ? "Create account" : "Sign in";
    e.target.textContent = creating ? "Already have an Acme account? Sign in" : "New at Acme? Create your Acme account";
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const email = form.elements.email.value.trim(), password = form.elements.password.value;
    if (creating) post("/sign-up/email", { email, password, name: form.elements.name.value.trim() || email.split("@")[0] });
    else post("/sign-in/email", { email, password });
  });`,
  );
}

export function consentPage(): Response {
  return page(
    "Allow access",
    `<h1>Let Stockroom know who you are?</h1>
<p>Stockroom will see your name and work email.</p>
<button id="allow">Allow</button>`,
    `${POST}
  document.getElementById("allow").addEventListener("click", () => post("/oauth2/consent", { accept: true }));`,
  );
}
