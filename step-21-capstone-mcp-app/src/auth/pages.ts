import { SITE_URL } from "./layout";
import { authPage, escapeHtml } from "./page-shell";

// The two pages a person sees while connecting the server from Claude or
// ChatGPT. Better Auth's OAuth server sends the browser here:
//   /sign-in  when nobody is signed in yet
//   /consent  to approve the AI app the first time it connects
// Both pages get a signed copy of the authorization request in their query
// string. They send it back as `oauth_query`, and Better Auth answers with the
// URL to go to next, so the pages need no OAuth logic of their own.
//
// /sign-in also works without an OAuth request when it is given `?next=`: a
// plain sign-in, used to check the Google setup. `next` is checked to be a path
// on this server, never another site.
//
// The look and the HTML safety rules live in page-shell.ts.

// Which app is connecting. With CIMD the client ID is the app's own URL, so its
// host names the app. Only an exact host gets a friendly name, so a look-alike
// address shows as what it is. Everything returned here is already escaped.
const APPS: Record<string, string> = { "claude.ai": "Claude", "chatgpt.com": "ChatGPT" };

function connecting(clientId: string | null): { app: string; host: string; doing: string } {
  let host = "";
  try {
    host = new URL(clientId ?? "").host;
  } catch {
    // Not a URL: a plain ID, or a sign-in with no app behind it.
  }
  const known = Object.hasOwn(APPS, host) ? APPS[host]! : "";
  return {
    app: escapeHtml(known || (host || clientId || "An app").slice(0, 80)),
    host: escapeHtml((host || clientId || "not given").slice(0, 80)),
    doing: known ? `Connecting Slate to ${known}` : "Connecting Slate",
  };
}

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
      // The words sit in a span, so changing them keeps the button's icon.
      const label = b.querySelector("span") || b;
      if (busy) { b.dataset.label = label.textContent; if (b.dataset.busy) label.textContent = b.dataset.busy; }
      else if (b.dataset.label) label.textContent = b.dataset.label;
    });
  }
  async function postAndFollow(path, body) {
    showError("");
    if (!oauthQuery && !next) {
      showError("This page needs a sign-in request from your AI app. Go back to Claude or ChatGPT and connect Slate again.");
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
      showError("Couldn't reach Slate. Check your connection and try again.");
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
    showError("You're signed in, but there's no sign-in request to continue. Go back to Claude or ChatGPT and connect Slate again.");
    return false;
  }
`;

// The tip beside the sign-in form teaches something that costs students marks in
// every subject: reading the command word. Plain radio buttons and CSS, so it works
// without script and with the keyboard. The advice is Slate's own, not an
// AKU-EB marking rule, and the page says so.
const word = (id: string, label: string, checked = "") =>
  `<label><input type="radio" name="word" id="w-${id}"${checked}><span>${label}</span></label>`;

const answer = (id: string, asks: string, question: string, body: string) =>
  `<div class="answer a-${id}"><p class="asks">${asks}</p><p class="q">${question}</p>${body}</div>`;

const steps = (...lines: string[]) => `<p class="steps">${lines.map((l) => `<span>${l}</span>`).join("")}</p>`;

const COMMAND_WORDS = `<section class="tip" aria-labelledby="board-title">
  <h2 id="board-title">Read the command word first</h2>
  <p>Pick one to see the answer it wants.</p>
  <fieldset class="words seg"><legend class="sr">Command word</legend><div>
    ${word("state", "State")}${word("define", "Define")}${word("calculate", "Calculate")}${word("explain", "Explain", " checked")}
  </div></fieldset>
  <div class="answers">
  ${answer("state", "Give the fact. No reason is needed.", "Biology: <em>State</em> one job of red blood cells.", "<p>Red blood cells carry oxygen around the body.</p>")}
  ${answer("define", "Give the exact meaning, in the words of your book.", "Physics: <em>Define</em> velocity.", "<p>Velocity is the rate of change of displacement.</p>")}
  ${answer("calculate", "Show the formula, the numbers, then the result with its unit.", "Mathematics: <em>Calculate</em> the area of a circle of radius 7 cm. Take π as 22/7.", steps("A = πr²", "A = 22/7 × 7 × 7", "A = 154 cm²"))}
  ${answer("explain", "Say why. Join the reason to the fact with “because”.", "Biology: <em>Explain</em> why most leaves look green.", "<p>Leaves look green because their chlorophyll absorbs mostly red and blue light and reflects much of the green light.</p>")}
  </div>
  <p>These are Slate's study tips, not an official AKU-EB marking scheme.</p>
</section>`;

const TRY_ASKING = `<aside class="tip" aria-labelledby="board-title">
  <h2 id="board-title">Once you allow it, try asking</h2>
  <ul class="asklist">
    <li>“Explain SLO 11.2.3 from my SSC Part II Chemistry syllabus.”</li>
    <li>“Show me my progress.”</li>
  </ul>
  <p>An SLO is one numbered line of your syllabus.</p>
</aside>`;

const GOOGLE_MARK = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.500c3.540 0 6.710 1.220 9.210 3.600l6.850-6.850C35.900 2.380 30.470 0 24 0 14.620 0 6.510 5.380 2.560 13.220l7.980 6.190C12.430 13.720 17.740 9.500 24 9.500z"/><path fill="#4285F4" d="M46.980 24.550c0-1.570-.15-3.090-.38-4.550H24v9.020h12.940c-.58 2.960-2.260 5.480-4.780 7.180l7.730 6c4.510-4.180 7.090-10.360 7.090-17.650z"/><path fill="#FBBC05" d="M10.530 28.590c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.980-6.190C.92 16.46 0 20.12 0 24c0 3.880.92 7.54 2.56 10.78l7.970-6.190z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;

export function signInPage(google: boolean, clientId: string | null = null): Response {
  return authPage(
    "Sign in to Slate",
    connecting(clientId).doing,
    `    <h1>Sign in to Slate</h1>
    <p class="lede">Study your AKU-EB subjects from your own textbooks.</p>
${
  google
    ? `    <div class="actions">
      <button type="button" id="google" data-busy="Opening Google…">${GOOGLE_MARK}<span>Continue with Google</span></button>
    </div>
    <p class="or">or use your email</p>
`
    : ""
}    <form id="form">
      <fieldset class="mode seg"><legend>Do you have a Slate account?</legend><div>
        <label><input type="radio" name="mode" value="in" checked><span>Sign in</span></label>
        <label><input type="radio" name="mode" value="up"><span>Create account</span></label>
      </div></fieldset>
      <label class="field" id="name-field" hidden><span>Your name</span><input name="name" autocomplete="name" maxlength="80"></label>
      <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required maxlength="254"></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required maxlength="128"></label>
      <p class="hint" id="hint" hidden>At least 8 characters. Keep it safe: it can't be reset yet.</p>
      <div class="actions"><button class="primary" id="submit" type="submit" data-busy="Please wait…"><span>Sign in</span></button></div>
    </form>
    <p id="error" class="error" role="alert" aria-live="assertive"></p>
    <p class="foot">By continuing you accept the <a href="${SITE_URL}/terms" target="_blank" rel="noopener">terms</a> and <a href="${SITE_URL}/privacy" target="_blank" rel="noopener">privacy policy</a>.</p>
`,
    COMMAND_WORDS,
    `${POST_AND_FOLLOW}${
      google
        ? `
  // Better Auth answers with Google's sign-in address. The signed OAuth request
  // goes along, so after Google the browser comes straight back to the next
  // page of the connection.
  document.getElementById("google").addEventListener("click", () =>
    postAndFollow("/sign-in/social", { provider: "google", callbackURL: next || "/sign-in", errorCallbackURL: "/sign-in" }));
  if (params.get("error") === "account_not_linked") showError("This email already has a password account. Sign in with your password.");
  else if (params.get("error")) showError("Google sign-in didn't finish. Try again.");`
        : ""
    }
  const form = document.getElementById("form");
  const field = (name) => form.elements.namedItem(name);
  const creating = () => field("mode").value === "up";
  function showMode() {
    const up = creating();
    document.getElementById("name-field").hidden = !up;
    document.getElementById("hint").hidden = !up;
    field("name").required = up;
    field("password").minLength = up ? 8 : 0;
    field("password").autocomplete = up ? "new-password" : "current-password";
    document.querySelector("#submit span").textContent = up ? "Create account" : "Sign in";
    showError("");
  }
  form.addEventListener("change", (e) => { if (e.target.name === "mode") showMode(); });
  showMode();
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const body = { email: field("email").value.trim(), password: field("password").value };
    if (creating()) postAndFollow("/sign-up/email", { ...body, name: field("name").value.trim() });
    else postAndFollow("/sign-in/email", body);
  });`,
  );
}

// One line of the consent list: what the app may do, then the detail. The
// hidden ": " keeps the two apart when the text is read aloud or copied
// ("See your progress: your own attempts…"), while the page shows them in
// two columns.
const permission = (label: string, detail: string) =>
  `      <li><b>${label}</b><span><span class="sr">: </span>${detail}</span></li>`;

// `profile` is the class and subject form (src/profile-web.ts): sign-in code
// doesn't know what a subject is.
export function consentPage(profile: string, clientId: string | null = null): Response {
  const { app, host, doing } = connecting(clientId);
  return authPage(
    "Allow access to Slate?",
    doing,
    `    <h1><span class="app" id="client">${app}</span> wants to use Slate</h1>
    <p class="lede">It will act as you until you disconnect it. It can reach only your own study space.</p>
${profile}
    <ul class="slip">
${permission("Explain your syllabus", "from approved textbook pages, and marks anything else as not from your book")}
${permission("See your progress", "your own attempts and marks")}
${permission("Delete your records", "only after you confirm it")}
    </ul>
    <details class="tech"><summary>Technical details</summary>
      <p>App address: <code>${host}</code><br>Permissions requested: <code id="scopes">the defaults</code></p>
    </details>
    <div class="actions">
      <button class="primary" id="allow" type="button" data-busy="Allowing…">Allow</button>
      <button id="deny" type="button" data-busy="Denying…">Deny</button>
    </div>
    <p id="error" class="error" role="alert" aria-live="assertive"></p>
    <p class="foot">Deny sends you back to the app without giving it access.</p>`,
    TRY_ASKING,
    `${POST_AND_FOLLOW}
  // POST_AND_FOLLOW already declares \`params\` (the page's own query). Its
  // scripts share one scope, so this one needs a different name: declaring
  // \`params\` twice is a SyntaxError that stops the whole script, and then
  // Allow and Deny do nothing.
  const request = new URLSearchParams(oauthQuery);
  document.getElementById("scopes").textContent = request.get("scope") || "the defaults";
  const picks = document.getElementById("profile");
  // Show what was chosen before, when this isn't the first app they connect.
  fetch("/api/profile", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : {}))
    .then(({ profile }) => {
      if (!profile) return;
      picks.querySelectorAll("input").forEach((i) => {
        i.checked = i.name === "grade" ? Number(i.value) === profile.grade : profile.subjects.includes(i.value);
      });
    })
    .catch(() => {});
  async function saveChoices() {
    showError("");
    const chosen = new FormData(picks);
    const body = { grade: Number(chosen.get("grade")), subjects: chosen.getAll("subject") };
    if (!body.grade || body.subjects.length === 0) { showError("Choose your part and at least one subject."); return false; }
    setBusy(true);
    const res = await fetch("/api/profile", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (res && res.ok) return true;
    showError(((res && (await res.json().catch(() => ({})))) || {}).message || "Couldn't save your choices. Try again.");
    return false;
  }
  document.getElementById("allow").addEventListener("click", async () => {
    if (await saveChoices()) postAndFollow("/oauth2/consent", { accept: true });
  });
  document.getElementById("deny").addEventListener("click", () => postAndFollow("/oauth2/consent", { accept: false }));`,
  );
}
