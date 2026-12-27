import { env } from "cloudflare:workers";

// The signed-in person's own email, from the sign-in database. Used only to
// check who may try a sandbox payment; never logged or returned.
export async function emailOf(userId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(userId).first<{ email: string }>();
  return row?.email ?? "";
}
