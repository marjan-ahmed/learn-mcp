import { env } from "cloudflare:workers";
import type { Role } from "./caller";

export type CompanyMember = { name: string; email: string; role: Role | string; joinedAt: string };

// The companies a user belongs to. `current` marks the company in the
// caller's token. The id is used by the company picker's form; tools that show
// the list to a model leave it out, because no tool takes a company id.
export type UserCompany = { id: string; name: string; role: Role | string; current: boolean };

export async function listCompaniesForUser(userId: string, currentOrgId: string): Promise<UserCompany[]> {
  const { results } = await env.DB.prepare(
    `SELECT o.id AS id, o.name AS name, m.role AS role, (o.id = ?) AS current
       FROM member m JOIN organization o ON o.id = m.organizationId
      WHERE m.userId = ?
      ORDER BY o.name`,
  )
    .bind(currentOrgId, userId)
    .all<{ id: string; name: string; role: string; current: number }>();
  return results.map((r) => ({ id: r.id, name: r.name, role: r.role, current: r.current === 1 }));
}

// The people in one company, admins first, then by name. The company ID comes
// from the caller (the verified token), never from a tool argument, so this
// can only ever list the caller's own company.
export async function listMembers(orgId: string, limit: number): Promise<{ members: CompanyMember[]; more: boolean }> {
  const { results } = await env.DB.prepare(
    `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
       FROM member m JOIN "user" u ON u.id = m.userId
      WHERE m.organizationId = ?
      ORDER BY CASE m.role WHEN 'admin' THEN 0 ELSE 1 END, u.name
      LIMIT ?`,
  )
    .bind(orgId, limit + 1)
    .all<CompanyMember>();
  // Asked for one extra row, only to know whether there are more.
  return { members: results.slice(0, limit), more: results.length > limit };
}
