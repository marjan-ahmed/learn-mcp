import { env } from "cloudflare:workers";
import {
  acceptInvitationRecord,
  createMembership,
  findInvitation,
  findMembership,
  findOrganization,
  normalizeEmail,
  setSessionActiveOrganization,
  type Invitation,
} from "./invitations";
import { getAuth } from "./index";
import { escapeHtml, page, redirectTo } from "./page-shell";

// The page an invited person opens to join a company.
//
// It is the one place in this step that acts on a BROWSER session instead of
// the connector's OAuth token: the invitee signs in normally (or creates an
// account), opens the link the admin passed them, and confirms. The server
// sends no email, so the link is the whole proof that they were invited; the
// session proves they own the address it was sent to.
//
// The rule this step can enforce without an email service: accept only for a
// signed-in user whose VERIFIED email equals the invited address. In this step
// password sign-up leaves emailVerified false and nothing can set it (SSO
// sign-in does, and an operator can), so the limit is written down in
// TENANCY.md. A later step with email delivery sends the link and verifies the
// address.
//
// GET only shows the invitation and a confirm form; POST changes membership,
// so a link preview or a scanner that fetches the URL can never join anyone.

type Ready = { kind: "ready"; invitation: Invitation; company: string };
type Outcome =
  | Ready
  | { kind: "missing" | "expired" | "canceled" | "used" | "wrong_email" | "unverified"; invitation?: Invitation; company?: string }
  | { kind: "already_member"; invitation: Invitation; company: string };

function validId(id: string): boolean {
  return id.length > 0 && id.length <= 128 && /^[A-Za-z0-9_-]+$/.test(id);
}

function nextPath(id: string): string {
  return `/accept-invitation?id=${encodeURIComponent(id)}`;
}

function shell(title: string, body: string, status: number, heading: string): Response {
  return page(
    title,
    `    <h1 class="label-face">${escapeHtml(heading)}</h1>
${body}`,
    "",
    status,
  );
}

function refusal(outcome: Exclude<Outcome, Ready | { kind: "already_member" }>): Response {
  switch (outcome.kind) {
    case "missing":
      return shell(
        "Invitation not found",
        `    <p class="lede">This invitation link doesn't match one we know. Check that you copied the whole link, or ask the company admin to invite you again.</p>
    <p class="foot">Stockroom sends no email; the admin who invited you gives you the link.</p>`,
        404,
        "This invitation doesn't exist",
      );
    case "expired":
      return shell(
        "Invitation expired",
        `    <p class="lede">This invitation has expired. Ask the company admin to invite you again; a new link takes a moment to create.</p>`,
        410,
        "This invitation has expired",
      );
    case "canceled":
      return shell(
        "Invitation canceled",
        `    <p class="lede">This invitation was canceled. Ask the company admin to invite you again.</p>`,
        410,
        "This invitation was canceled",
      );
    case "used":
      return shell(
        "Invitation already used",
        `    <p class="lede">This invitation has already been accepted. If you think that wasn't you, ask the company admin to check the company's members.</p>`,
        409,
        "This invitation was already used",
      );
    case "wrong_email":
      return shell(
        "Different email address",
        `    <p class="lede">This invitation is for a different email address. Sign in with the address it was sent to, then open the link again.</p>
    <p class="foot">For your safety the page doesn't show the invited address.</p>`,
        403,
        "This invitation is for another address",
      );
    case "unverified":
      return shell(
        "Verify your email first",
        `    <p class="lede">Your email address isn't verified yet, so it can't be used to accept an invitation.</p>
    <p class="lede">Stockroom has no email service in this step. Sign in through your company's single sign-on, or ask the operator to verify the address, then open this link again.</p>`,
        403,
        "Verify your email first",
      );
  }
}

async function outcomeFor(invitation: Invitation, user: { id: string; email: string; emailVerified: boolean }): Promise<Outcome> {
  const company = (await findOrganization(invitation.organizationId))?.name;
  if (!company) return { kind: "missing" };

  if (invitation.status === "accepted") {
    const membership = await findMembership(invitation.organizationId, user.id);
    return membership ? { kind: "already_member", invitation, company } : { kind: "used", invitation, company };
  }
  if (invitation.status !== "pending") return { kind: "canceled", invitation, company };
  if (new Date(invitation.expiresAt).getTime() <= Date.now()) return { kind: "expired", invitation, company };
  if (normalizeEmail(user.email) !== normalizeEmail(invitation.email)) return { kind: "wrong_email", invitation, company };
  if (user.emailVerified !== true) return { kind: "unverified", invitation, company };
  return { kind: "ready", invitation, company };
}

function successPage(company: string, role: string, already: boolean): Response {
  return shell(
    "You joined the company",
    `    <h1 class="label-face">${already ? "You're already in" : "You're in"} ${escapeHtml(company)}</h1>
    <p class="lede">Your role there is ${escapeHtml(role)}.</p>
    <p>To work in this company, disconnect Stockroom in Claude or ChatGPT and connect it again. Sign-in asks which company you want; choose ${escapeHtml(company)}.</p>
    <p class="foot">Your current connection still speaks for the company it started with. No tool can switch it.</p>`,
    200,
    already ? "You're already a member" : "Welcome to the company",
  );
}

function invitationPage(outcome: Ready): Response {
  const { invitation, company } = outcome;
  const role = invitation.role === "admin" ? "admin" : "member";
  return page(
    "Accept your invitation",
    `    <h1 class="label-face">Join ${escapeHtml(company)}</h1>
    <p class="lede">You were invited to work in this company's Stockroom.</p>
    <dl class="detail">
      <div><dt>Company</dt><dd>${escapeHtml(company)}</dd></div>
      <div><dt>Your role</dt><dd>${escapeHtml(role)}</dd></div>
      <div><dt>Signed in as</dt><dd>${escapeHtml(invitation.email)}</dd></div>
    </dl>
    <form method="post" action="/accept-invitation">
      <input type="hidden" name="id" value="${escapeHtml(invitation.id)}">
      <div class="actions">
        <button class="primary" type="submit">Join ${escapeHtml(company)}</button>
      </div>
    </form>
    <p class="foot">Joining adds this company to your account; it doesn't remove your own company.</p>`,
    "",
  );
}

async function handlePost(request: Request): Promise<Response> {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const ownOrigin = new URL(request.url).origin;
  const configuredOrigin = new URL(env.BETTER_AUTH_URL).origin;
  // Same-site browser requests: our own page, by Origin or by Sec-Fetch-Site.
  // A chat app or another site posts with Sec-Fetch-Site "cross-site" and a foreign Origin, so it fails both checks.
  const fromOurPage = fetchSite === "same-origin" || origin === ownOrigin || origin === configuredOrigin;
  // Non-browser clients send neither header; they still need the session cookie below.
  const noBrowserHeaders = origin === null && fetchSite === null;
  if (!fromOurPage && !noBrowserHeaders) {
    return shell("Refused", `    <p class="lede">This form didn't come from Stockroom, so nothing was changed.</p>`, 403, "Nothing was changed");
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    return shell("Refused", `    <p class="lede">This page accepts a form submission only.</p>`, 400, "Nothing was changed");
  }
  const form = await request.formData();
  const id = String(form.get("id") ?? "").trim();
  if (!validId(id)) return refusal({ kind: "missing" });

  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return redirectTo(`/sign-in?next=${encodeURIComponent(nextPath(id))}`);

  const invitation = await findInvitation(id);
  if (!invitation) return refusal({ kind: "missing" });
  const outcome = await outcomeFor(invitation, session.user);

  if (outcome.kind === "already_member") {
    await acceptInvitationRecord(id);
    return successPage(outcome.company, invitation.role === "admin" ? "admin" : "member", true);
  }
  if (outcome.kind !== "ready") return refusal(outcome);

  const orgId = invitation.organizationId;
  const role = invitation.role === "admin" ? "admin" : "member";

  // Add the membership if it isn't there yet, then mark the invitation used.
  // A double submit can race; the second one finds the member already there
  // and still ends in the same state.
  const existing = await findMembership(orgId, session.user.id);
  if (!existing) await createMembership(orgId, session.user.id, role);
  await acceptInvitationRecord(id);

  // Make the new company the session's active one, so the reconnect that
  // follows starts on it (the picker still lets them choose another).
  await setSessionActiveOrganization(session.session.token, orgId);

  return redirectTo(nextPath(id));
}

export async function acceptInvitationPage(request: Request): Promise<Response> {
  if (request.method === "POST") return handlePost(request);

  const url = new URL(request.url);
  const id = (url.searchParams.get("id") ?? "").trim();
  if (!validId(id)) return refusal({ kind: "missing" });

  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return redirectTo(`/sign-in?next=${encodeURIComponent(nextPath(id))}`);

  const invitation = await findInvitation(id);
  if (!invitation) return refusal({ kind: "missing" });
  const outcome = await outcomeFor(invitation, session.user);
  if (outcome.kind === "already_member") {
    return successPage(outcome.company, invitation.role === "admin" ? "admin" : "member", true);
  }
  if (outcome.kind !== "ready") return refusal(outcome);
  return invitationPage(outcome);
}
