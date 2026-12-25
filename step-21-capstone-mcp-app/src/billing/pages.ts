import { page } from "../auth/page-shell";

// Where Stripe sends the browser afterwards. Anyone can open these, so they
// promise nothing: the plan changes when the webhook arrives, not here.
export function billingDonePage(): Response {
  return page(
    "Back to your chat",
    `    <h1 class="label-face">You can close this page</h1>
    <p class="lede">Your plan changes as soon as Stripe confirms the payment, usually within a minute. Go back to Claude or ChatGPT to carry on.</p>`,
    "",
  );
}

export function billingCancelledPage(): Response {
  return page(
    "Nothing was charged",
    `    <h1 class="label-face">Nothing was charged</h1>
    <p class="lede">Your plan is the same as before. To try again, ask for a new upgrade link in Claude or ChatGPT.</p>`,
    "",
  );
}
