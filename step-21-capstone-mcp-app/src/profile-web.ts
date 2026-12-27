import { getAuth } from "./auth";
import { forTenant } from "./db/tenant";
import { CLASSES, ProfileInputSchema, readProfile, saveProfile, SUBJECTS } from "./profile";
import { safeDbErrorFields } from "./tools/errors";

// The class and subject choices on the consent page, so they are asked the
// moment someone connects an AI app, whichever app it is.

const choice = (type: "radio" | "checkbox", name: string, value: string | number, label: string) =>
  `<label><input type="${type}" name="${name}" value="${value}"><span>${label}</span></label>`;

// Names come from our own content/catalog.json, never from a person.
export const PROFILE_FIELDS = `    <form id="profile">
      <fieldset class="picks"><legend>Your level and part</legend>
        ${CLASSES.map((c) => choice("radio", "grade", c.grade, c.name)).join("")}
      </fieldset>
      <fieldset class="picks"><legend>Subjects you want to study</legend>
        ${SUBJECTS.map((s) => choice("checkbox", "subject", s.slug, s.name)).join("")}
      </fieldset>
    </form>`;

// GET returns the signed-in person's choices; POST saves them. Who they are
// comes from the session cookie alone.
export async function profileRoute(request: Request, baseURL: string): Promise<Response> {
  const signedIn = await getAuth().api.getSession({ headers: request.headers });
  const orgId = (signedIn?.session as { activeOrganizationId?: unknown } | undefined)?.activeOrganizationId;
  if (!signedIn || typeof orgId !== "string" || orgId === "") {
    return Response.json({ message: "Your sign-in has ended. Connect Slate again from your AI app." }, { status: 401 });
  }
  const who = { orgId, userId: signedIn.user.id };
  try {
    if (request.method === "GET") return Response.json({ profile: await forTenant(who, (c) => readProfile(c, who)) });
    // Another site's page must not be able to write with the visitor's cookie.
    if (request.headers.get("origin") !== new URL(baseURL).origin) return Response.json({ message: "Not allowed from here." }, { status: 403 });
    const body = ProfileInputSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return Response.json({ message: "Choose your part and at least one subject." }, { status: 400 });
    return Response.json({ profile: await forTenant(who, (c) => saveProfile(c, who, body.data)) });
  } catch (err) {
    console.error(JSON.stringify({ event: "db_error", route: "profile", ...safeDbErrorFields(err) }));
    return Response.json({ message: "Couldn't save just now. Try again in a moment." }, { status: 503 });
  }
}
