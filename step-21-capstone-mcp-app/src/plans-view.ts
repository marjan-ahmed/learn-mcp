import { SITE_URL } from "./auth/layout";
import { countPlansView } from "./db/tenant";
import { safeDbErrorFields } from "./tools/errors";

// POST /count/plans: the home page says "the plans were seen once more"
// (src/site/plans.ts). It reads and stores nothing about the visitor. Anyone can
// call it by hand, so the number is a guide, not proof.
export const PLANS_VIEW_PATH = "/count/plans";

export async function plansView(request: Request): Promise<Response> {
  if (request.method !== "POST" || request.headers.get("origin") !== SITE_URL) return new Response(null, { status: 403 });
  try {
    await countPlansView();
  } catch (err) {
    console.error(JSON.stringify({ event: "plans_view_error", ...safeDbErrorFields(err) }));
  }
  return new Response(null, { status: 204, headers: { "access-control-allow-origin": SITE_URL } });
}
