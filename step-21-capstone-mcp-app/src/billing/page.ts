import { env } from "cloudflare:workers";
import { renderSVG } from "uqr";
import { z } from "zod";
import { siteFooter, slimHeader } from "../auth/layout";
import { escapeHtml, page } from "../auth/page-shell";
import { ownerOf, type Self } from "../db/tenant";
import { safeDbErrorFields } from "../tools/errors";
import { comparePlans, OUTCOME, passFacts, PLAN_STYLE, PRICE } from "../site/plan-cards";
import { readCheckout, startPayment, type CheckoutState } from "./checkout";
import { rupees } from "./plans";
import { paymentsReady, RaastNotEnabled, TEST_MODE } from "./safepay";
import { settleOpen } from "./settle";

// The payment page, outside the chat:
//   GET  /pay/<id>         what is being bought, and the ways to pay
//   POST /pay/<id>         starts a card payment, a Raast QR code or a Raast request
//   GET  /pay/<id>/status  asks Safepay whether it was paid
//
// Whoever has the link can pay for the student, such as a parent, so nobody signs
// in here and the page shows no name, email or study record. A card number is
// typed on Safepay's own page, never on this one.

const PATH = /^\/pay\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(\/status)?$/;

const Start = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("card") }),
  z.strictObject({ method: z.literal("raast") }),
  z.strictObject({ method: z.literal("raast_request"), account: z.string().max(40) }),
]);

// A Raast ID is a mobile number (03001234567); the other choice is an IBAN.
function payerOf(typed: string) {
  const text = typed.replace(/[\s-]/g, "").toUpperCase().replace(/^(\+92|0092)(?=3\d{9}$)/, "0");
  if (/^03\d{9}$/.test(text)) return { identifier_kind: "RAAST_ID" as const, identifier: text };
  if (/^PK\d{2}[A-Z]{4}[A-Z0-9]{16}$/.test(text)) return { identifier_kind: "IBAN" as const, identifier: text };
  return null;
}

export async function payRoute(request: Request): Promise<Response> {
  const match = PATH.exec(new URL(request.url).pathname);
  if (!match) return notFound();
  const [, id, status] = match as unknown as [string, string, string | undefined];
  try {
    const who = await ownerOf("checkout", id);
    const checkout = who && (await readCheckout(who, id));
    if (!who || !checkout) return notFound();
    if (request.method === "GET") return status ? await statusOf(who, id, checkout) : payPage(id, checkout);
    if (request.method === "POST" && !status) return await start(request, who, id, checkout);
    return new Response("Method Not Allowed", { status: 405 });
  } catch (err) {
    console.error(JSON.stringify({ event: "pay_error", ...safeDbErrorFields(err) }));
    if (err instanceof RaastNotEnabled) return Response.json({ message: "Raast isn't switched on for Slate yet. Nothing was charged. Pay by card instead." }, { status: 503 });
    const message = "Couldn't reach the payment service. You have not been charged by this step. Try again in a moment.";
    return request.method === "POST" || status ? Response.json({ message }, { status: 503 }) : simplePage("Try again in a moment", message, 503);
  }
}

async function statusOf(who: Self, id: string, checkout: CheckoutState): Promise<Response> {
  if (checkout.paid) return Response.json({ paid: true, failed: false });
  const { attemptFailed } = await settleOpen(who, id);
  // Read again: the webhook may have finished it while we asked.
  return Response.json({ paid: (await readCheckout(who, id))?.paid === true, failed: attemptFailed });
}

async function start(request: Request, who: Self, id: string, checkout: CheckoutState): Promise<Response> {
  if (request.headers.get("origin") !== new URL(env.BETTER_AUTH_URL).origin) return Response.json({ message: "Not allowed from here." }, { status: 403 });
  if (!paymentsReady()) return Response.json({ message: "Paying isn't open yet." }, { status: 503 });
  const body = Start.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ message: "Choose a way to pay." }, { status: 400 });
  const payer = body.data.method === "raast_request" ? payerOf(body.data.account) : undefined;
  if (payer === null) return Response.json({ message: "Enter a mobile number like 03001234567, or an IBAN that starts with PK." }, { status: 400 });

  const started = await startPayment(who, id, checkout, body.data.method === "card" ? "card" : "raast", payer);
  if (started === "closed") return Response.json({ message: "This payment link is finished. Ask Slate in your chat for a new one." }, { status: 410 });
  return Response.json({
    url: started.url ?? null,
    // Drawn here, so the page loads nothing from another site.
    qr: started.qr ? renderSVG(started.qr, { border: 2 }) : null,
    expires_at: started.expiresAt ?? null,
  });
}

const notFound = () => simplePage("This link isn't right", "Ask Slate in your chat for a new payment link.", 404);

function simplePage(title: string, text: string, status = 200): Response {
  return page(title, `${slimHeader("Paying for Slate")}\n<main class="layout" id="main"><div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></div></main>\n${siteFooter(true)}`, "", status);
}

const what = (c: CheckoutState) => (c.plan === "tutor_seats" ? `${c.seats} tutor seat${c.seats === 1 ? "" : "s"}, ${c.days} days each` : `Slate for ${c.days} days, every chapter it has loaded`);
const doneText = (c: CheckoutState) =>
  c.plan === "tutor_seats" ? "Go back to your chat and ask Slate for your plan to see the seat codes." : "Go back to your chat. Your next question to Slate already uses the new plan.";

const SAFE = `<p class="hint">Payments are handled by Safepay. Your card number never reaches Slate or the chat.</p>`;
const SEATS_TIP = `<aside class="tip">
    <h2>What each student gets</h2>
    <ul class="asklist">
      <li>Every chapter Slate has loaded. More are being added.</li>
      <li>100 calls a day instead of 20.</li>
      <li>A code for each student. You can't see their marks.</li>
    </ul>
    <p>Payments are handled by Safepay. Your card number never reaches Slate or the chat.</p>
  </aside>`;

function payPage(id: string, c: CheckoutState): Response {
  if (c.paid) return simplePage("Payment received", doneText(c));
  if (c.expired) return simplePage("This link has expired", "Payment links last one hour. Ask Slate in your chat for a new one.", 410);
  const price = escapeHtml(rupees(c.amountPaisa));
  // A student's pass gets the home page's order: what it does, Free beside Monthly,
  // the price and its terms, and only then the ways to pay.
  const seats = c.plan === "tutor_seats";
  return page(
    "Pay for Slate",
    `${slimHeader("Paying for Slate")}
<main class="layout" id="main">
  <div>
    <h1 id="title">${seats ? `Pay ${price}` : OUTCOME.title}</h1>
    <p id="intro">${seats ? `${escapeHtml(what(c))}.` : OUTCOME.text}</p>
    <div id="offer">
    ${seats ? "" : comparePlans()}
    <div class="plan monthly dark"><h2>${seats ? "Before you pay" : "The 30-day pass"}</h2>${seats ? "" : PRICE}${passFacts()}</div>
    </div>
    ${TEST_MODE ? `<p class="hint"><b>Test mode.</b> No real money moves. Use a Safepay test card. The QR code is a sample that no app can pay.</p>` : ""}
    <div id="ways">
      <div class="actions"><button class="primary" id="card"><span>Pay ${price} by card</span></button></div>
      <p class="or">or with JazzCash, Easypaisa or a bank app</p>
      <div class="actions"><button id="raast"><span>Show a Raast QR code</span></button></div>
      <form id="request">
        <label class="field"><span>On this phone? Enter your Raast mobile number or IBAN</span><input id="account" name="account" autocomplete="off" maxlength="40" placeholder="03001234567" required></label>
        <p class="hint">Slate passes this to Safepay and does not keep it.</p>
        <div class="actions"><button><span>Send a request to my app</span></button></div>
      </form>
    </div>
    ${seats ? "" : SAFE}
    <div id="qr" hidden></div>
    <p id="say" role="status" aria-live="polite"></p>
    <p class="error" id="error" role="alert"></p>
    <div class="actions" id="again" hidden><button id="retry"><span>Choose another way to pay</span></button></div>
  </div>
${seats ? SEATS_TIP : ""}
</main>
${siteFooter(true)}`,
    `const DONE = ${JSON.stringify(doneText(c))};${SCRIPT}`,
    200,
    { style: `${PLAN_STYLE} #offer { display: grid; gap: 1.25rem; margin-block: 1.25rem; }${seats ? "" : " .layout { max-width: 40rem; } @media (min-width: 54rem) { .layout { grid-template-columns: minmax(0, 1fr); } }"}` },
  );
}

const SCRIPT = `
  const at = (id) => document.getElementById(id);
  const here = location.pathname;
  let round = 0;
  const say = (text) => { at("say").textContent = text; };
  const fail = (text) => { at("error").textContent = text; };
  const busy = (on) => document.querySelectorAll("button").forEach((b) => { b.disabled = on; });
  function choose() { round++; at("ways").hidden = false; at("qr").hidden = true; at("again").hidden = true; say(""); }
  async function begin(body) {
    fail(""); busy(true);
    try {
      const res = await fetch(here, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { fail(data.message || "Something went wrong. Try again."); return null; }
      return data;
    } catch { fail("Couldn't reach Slate. Check your connection and try again."); return null; }
    finally { busy(false); }
  }
  // Asks less and less often, one question at a time, until paid or too late.
  async function watch(until, late) {
    const mine = ++round;
    for (let wait = 3000; Date.now() < until && mine === round; wait = Math.min(wait + 1000, 10000)) {
      const data = await fetch(here + "/status").then((r) => r.json()).catch(() => ({}));
      if (mine !== round) return;
      if (data.paid) {
        at("title").textContent = "Payment received"; at("intro").textContent = DONE;
        at("ways").hidden = at("qr").hidden = at("again").hidden = at("offer").hidden = true; say(""); return;
      }
      if (data.failed) { choose(); fail("That payment didn't go through. You can try again."); return; }
      await new Promise((r) => setTimeout(r, wait));
    }
    if (mine === round) { choose(); fail(late); }
  }
  const LATE = "This request has expired. If you already paid, your plan will still update. Otherwise try again.";
  at("card").onclick = async () => { const d = await begin({ method: "card" }); if (d) location.assign(d.url); };
  at("raast").onclick = async () => {
    const d = await begin({ method: "raast" });
    if (!d) return;
    at("qr").innerHTML = d.qr; at("qr").hidden = false; at("ways").hidden = true; at("again").hidden = false;
    say("Open JazzCash, Easypaisa or your bank app, choose Scan, and approve the payment. The code lasts 15 minutes.");
    watch(d.expires_at, LATE);
  };
  at("request").onsubmit = async (e) => {
    e.preventDefault();
    const d = await begin({ method: "raast_request", account: at("account").value });
    if (!d) return;
    // No other way to pay is shown while a request is waiting in their app.
    at("account").value = ""; at("ways").hidden = true;
    say("Request sent. Open your bank or wallet app and approve it within 15 minutes.");
    watch(d.expires_at, LATE);
  };
  at("retry").onclick = () => { fail(""); choose(); };
  if (new URLSearchParams(location.search).has("back")) {
    at("ways").hidden = true; at("again").hidden = false; say("Checking your payment with Safepay.");
    watch(Date.now() + 90000, "No payment has arrived yet. If you paid, wait a minute and reload this page. Otherwise try again.");
  }
`;
