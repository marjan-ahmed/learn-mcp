import { listCompaniesForUser } from "./members";
import { getAuth } from "./index";
import { escapeHtml, page, redirectTo } from "./page-shell";

// The company picker: the page Better Auth's OAuth server shows when the
// signed-in person belongs to more than one company (postLogin.shouldRedirect
// in options.ts). It is how "work in another company by reconnecting" works:
// the connection's token speaks for the company chosen here, and no MCP tool
// can change that.
//
// The page only lists the person's own memberships. The choice is saved with
// the organization plugin's own /organization/set-active endpoint, which
// re-checks membership, and then the OAuth flow continues with
// /oauth2/continue. Picking a company the person doesn't belong to therefore
// can't work, whatever the page posts.
//
// GET only: the form's script makes two same-origin calls. If the page is
// opened directly (no OAuth query), it just changes the active company and says
// to reconnect.

export async function selectCompanyPage(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const auth = getAuth();
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return redirectTo(`/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`);
  }

  const companies = await listCompaniesForUser(session.user.id, session.session.activeOrganizationId ?? "");
  if (companies.length === 0) {
    return page(
      "No companies",
      `    <h1 class="label-face">No companies yet</h1>
    <p class="lede">This account doesn't belong to a company. Create one, or ask an admin to invite you, then reconnect Stockroom.</p>`,
      "",
      409,
    );
  }

  const rows = companies
    .map(
      (company) => `      <li>
        <label>
          <input type="radio" name="company" value="${escapeHtml(company.id)}"${company.current ? " checked" : ""}>
          <span><b>${escapeHtml(company.name)}</b><small>${escapeHtml(company.role)}${company.current ? " · your current company" : ""}</small></span>
        </label>
      </li>`,
    )
    .join("\n");

  return page(
    "Choose a company",
    `    <h1 class="label-face">Which company are you working in?</h1>
    <p class="lede">Stockroom will read and write only the company you choose. To change it later, disconnect and connect again.</p>
    <form id="form" novalidate>
      <ul class="companies">
${rows}
      </ul>
      <div class="actions" id="actions">
        <button class="primary" type="submit" data-busy="Opening…">Continue</button>
      </div>
      <p id="error" class="error" role="alert" aria-live="assertive"></p>
    </form>
    <p class="foot">You only see companies you belong to. The choice is checked again on the server.</p>`,
    `  const form = document.getElementById("form");
  const errorBox = document.getElementById("error");
  const actions = document.getElementById("actions");
  const oauthQuery = location.search.startsWith("?") ? location.search.slice(1) : "";
  const button = form.querySelector("button");

  function showError(message) { errorBox.textContent = message; }

  async function post(path, body) {
    const res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error_description || data.error || "Request failed (" + res.status + ").");
    return data;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showError("");
    const organizationId = form.elements.company.value;
    if (!organizationId) { showError("Choose a company first."); return; }

    button.disabled = true;
    const label = button.textContent;
    button.textContent = "Opening…";
    try {
      // The plugin checks that this user is a member before saving the choice.
      await post("/organization/set-active", { organizationId });

      if (!oauthQuery) {
        actions.hidden = true;
        const done = document.createElement("p");
        done.className = "lede";
        done.textContent = "Company changed. Disconnect Stockroom in Claude or ChatGPT and connect it again to work in it.";
        form.appendChild(done);
        return;
      }

      const data = await post("/oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
      if (!data.url) throw new Error("The sign-in couldn't continue. Go back to Claude or ChatGPT and connect Stockroom again.");
      location.href = data.url;
    } catch (err) {
      button.disabled = false;
      button.textContent = label;
      showError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    }
  });`,
  );
}
