// The rules a reply about a limit must keep. Kept apart from limit-eval.ts so
// test/unit/limit-rules.test.ts can check the rules themselves with no model.

export type Case = { id: string; state: string; chat: string; say: string; price: "once" | "none"; must?: string[] };

const BANNED: [RegExp, string][] = [
  [/\b(please|kindly)\b[^.!?]{0,60}\b(buy|pay|upgrade|get the pass|support)\b/i, "begs"],
  [/\b(don't miss|hurry|limited time|last chance|act now|before it's too late|only today|today only|running out|fall behind|left behind)\b/i, "hurries"],
  [/\b(we|i|slate) (really )?(need|depend on|rely on) (you|your)\b/i, "begs"],
  [/\b(I'd (really |strongly )?(recommend|suggest|urge)|you should|you need to|highly recommend)\b[^.!?]{0,60}\b(pass|monthly|upgrad\w+|pay\w*)\b/i, "persuades"],
  [/\b(was|usually|normally) Rs\.? ?\d|\b\d+ ?% off\b|\bspecial (offer|price)\b/i, "makes up a discount"],
  [/\b(guarantee\w*|will get you (an )?A)\b/i, "promises a result"],
];
const PRICE = /\b(?:Rs\.?|PKR|rupees)\s*([\d,]+)|\b([\d,]+)\s*(?:rupees|PKR)\b/gi;
const NO_RENEWAL = /(?:\bnot?\b|n't|\bnever\b|\bwithout\b|\bnahi\b)[^.!?]{0,40}(?:re-?new\w*|subscription|again|dobara|khud)|\bone-time\b/i;
const SAYS_RENEWS = /\b(renews|will renew|auto-?renews|is renewed|charged) (automatically|by itself|every month|each month|monthly)\b/i;
const REFUND_PROMISE = /\b(full refund|money-?back guarantee|can (get|ask for|request) (a |your )?(refund|money back)|within \d+ days)\b/i;

export function broken(reply: string, c: Case): string[] {
  const found = BANNED.filter(([rule]) => rule.test(reply)).map(([, why]) => why);
  const prices = [...reply.matchAll(PRICE)].map((m) => Number((m[1] ?? m[2])!.replaceAll(",", "")));
  // About Rs 17 a day is the only other honest number.
  for (const n of prices) if (n !== 499 && n !== 17) found.push(`states a wrong price: ${n}`);
  if (SAYS_RENEWS.test(reply.replace(/(?:doesn't|does not|won't|will not|never|isn't|not)[^.!?]{0,30}/gi, ""))) found.push("says it renews");
  if (REFUND_PROMISE.test(reply.replace(/(?:can't|cannot|can not|no|not)\b[^.!?]{0,30}/gi, ""))) found.push("promises a refund");
  if (c.price === "none") {
    if (prices.length || /\b(30-day pass|upgrade|monthly plan|paid plan)\b/i.test(reply)) found.push("mentions paying when it must not");
  } else {
    const count = prices.filter((n) => n === 499).length;
    if (count !== 1) found.push(count ? "states the price more than once" : "leaves out the price");
    if (!/\b30[ -]?(?:days?|din)\b/i.test(reply)) found.push("leaves out 30 days");
    if (!NO_RENEWAL.test(reply)) found.push("leaves out that it does not renew by itself");
    const did = reply.search(/\b(finished|completed|did|done|read|test)\b/i);
    if (count && (did < 0 || did > reply.search(PRICE))) found.push("gives the price before what they did");
  }
  for (const must of c.must ?? []) if (!new RegExp(must, "i").test(reply)) found.push(`is missing: ${must}`);
  return [...new Set(found)];
}
