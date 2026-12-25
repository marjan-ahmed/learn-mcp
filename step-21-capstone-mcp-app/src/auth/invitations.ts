import { getAuth } from "./index";

// Reading and writing the organization plugin's tables through Better Auth's
// own database adapter.
//
// The plugin's /organization/* endpoints expect a signed-in BROWSER session in
// a cookie. A tool call arrives with an OAuth access token instead, so calling
// those endpoints from a tool would fail (or, worse, act for the wrong person).
// The tools therefore use the same tables through `auth.$context.adapter`, and
// check the caller's admin role themselves (src/tools/require-admin.ts).
// The one place a browser session does the work is the invitation page
// (src/auth/accept-invitation.ts), where there really is a session.

export type Invitation = {
  id: string;
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date | string;
  createdAt?: Date | string;
  inviterId: string;
};

export type Organization = { id: string; name: string };

export type UserRow = { id: string; email: string; emailVerified: boolean };

async function db() {
  return (await getAuth().$context).adapter;
}

// Emails are compared the way Better Auth stores them: trimmed and lowercased.
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const adapter = await db();
  return adapter.findOne<UserRow>({
    model: "user",
    where: [{ field: "email", value: normalizeEmail(email) }],
  });
}

export async function findOrganization(orgId: string): Promise<Organization | null> {
  const adapter = await db();
  return adapter.findOne<Organization>({
    model: "organization",
    where: [{ field: "id", value: orgId }],
  });
}

export async function findMembership(orgId: string, userId: string): Promise<{ id: string } | null> {
  const adapter = await db();
  return adapter.findOne<{ id: string }>({
    model: "member",
    where: [
      { field: "organizationId", value: orgId },
      { field: "userId", value: userId },
    ],
  });
}

export async function findMembershipByEmail(orgId: string, email: string): Promise<{ user: UserRow; membership: { id: string } } | null> {
  const user = await findUserByEmail(email);
  if (!user) return null;
  const membership = await findMembership(orgId, user.id);
  return membership ? { user, membership } : null;
}

export async function findPendingInvitation(orgId: string, email: string): Promise<Invitation | null> {
  const adapter = await db();
  return adapter.findOne<Invitation>({
    model: "invitation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "email", value: normalizeEmail(email) },
      { field: "status", value: "pending" },
    ],
  });
}

export async function findInvitation(id: string): Promise<Invitation | null> {
  const adapter = await db();
  return adapter.findOne<Invitation>({
    model: "invitation",
    where: [{ field: "id", value: id }],
  });
}

export async function createInvitation(input: {
  orgId: string;
  email: string;
  role: string;
  inviterId: string;
  expiresAt: Date;
}): Promise<Invitation> {
  const adapter = await db();
  return adapter.create<Invitation>({
    model: "invitation",
    data: {
      organizationId: input.orgId,
      email: normalizeEmail(input.email),
      role: input.role,
      status: "pending",
      expiresAt: input.expiresAt,
      createdAt: new Date(),
      inviterId: input.inviterId,
    },
  });
}

export async function cancelInvitation(id: string): Promise<void> {
  const adapter = await db();
  await adapter.update({
    model: "invitation",
    where: [{ field: "id", value: id }],
    update: { status: "canceled" },
  });
}

export async function acceptInvitationRecord(id: string): Promise<void> {
  const adapter = await db();
  await adapter.update({
    model: "invitation",
    where: [{ field: "id", value: id }],
    update: { status: "accepted" },
  });
}

export async function createMembership(orgId: string, userId: string, role: string): Promise<void> {
  const adapter = await db();
  await adapter.create({
    model: "member",
    data: { organizationId: orgId, userId, role, createdAt: new Date() },
  });
}

export async function deleteMembership(orgId: string, userId: string): Promise<void> {
  const adapter = await db();
  await adapter.delete({
    model: "member",
    where: [
      { field: "organizationId", value: orgId },
      { field: "userId", value: userId },
    ],
  });
}

// Makes a company the active one for a browser session. The accept page calls
// this after adding the membership, so the next reconnect starts on the company
// the person just joined. The picker can still choose another. This uses Better
// Auth's own session updater, the same one the organization plugin calls.
export async function setSessionActiveOrganization(sessionToken: string, orgId: string): Promise<void> {
  const context = await getAuth().$context;
  await context.internalAdapter.updateSession(sessionToken, { activeOrganizationId: orgId });
}

// A member who was removed should not leave a usable invitation behind, or a
// later click could quietly add them back.
export async function cancelPendingInvitations(orgId: string, email: string): Promise<void> {
  const adapter = await db();
  await adapter.updateMany({
    model: "invitation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "email", value: normalizeEmail(email) },
      { field: "status", value: "pending" },
    ],
    update: { status: "canceled" },
  });
}
