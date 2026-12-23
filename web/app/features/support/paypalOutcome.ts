// What the PayPal/Venmo button says and records when a step refuses (task 89: five refused tips in
// a night left no trace, and the person saw "Something went wrong. Try again." whether or not money
// had moved). Pure: PayPalButton.tsx and PayPalSubscribeButton.tsx (the Supporter subscription:
// step "subscribe" is our server creating it, for=subscription) are the callers.
//
//   - The row it records (site.client_errors, source "paypal") is the step, the outcome and PayPal's
//     error CLASS — plus PayPal's own UPPER_CASE code when its text carries one. Never PayPal's text
//     itself: an SDK message can name the payer.
//   - The sentence the person reads says "You were not charged" only where no money can have
//     moved. Approving in PayPal's window does not take the money — our capture call does — so a
//     refusal before the capture, our own capture refusals, and PayPal answering the capture with a
//     4xx are all "not charged". A capture with no readable answer may have taken it: then the
//     sentence says to check PayPal (or Venmo) before trying again.

export type PaypalVia = "paypal" | "venmo";
export type PaypalTraceInput = {
  step: "order" | "subscribe" | "sdk" | "capture" | "cancel";
  outcome: "error" | "refused" | "cancel";
  via: PaypalVia;
  purpose: "tip" | "points" | "subscription";
  cls?: string;
  code?: string | null;
  status?: number | null;
  charged?: "no" | "unknown";
};

const CODE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,60}\b/;

/** PayPal's error as a class, and its UPPER_CASE code (INSTRUMENT_DECLINED…) when it carries one. */
export function paypalErrorClass(err: unknown): { cls: string; code: string | null } {
  const text = err instanceof Error ? `${err.name} ${err.message}` : typeof err === "string" ? err : "";
  if (/popup close/i.test(text)) return { cls: "popup_closed", code: null };
  if (/(popup|window)[^.]*block|block[^.]*(popup|window)/i.test(text)) return { cls: "popup_blocked", code: null };
  const code = CODE.exec(text)?.[0] ?? null;
  if (code) return { cls: "paypal_code", code };
  if (/failed to fetch|network|load failed/i.test(text)) return { cls: "network", code: null };
  return { cls: "other", code: null };
}

/** The one client-error row for a refused step, in a fixed shape. */
export function paypalTrace(t: PaypalTraceInput): string {
  const parts = [`paypal ${t.step}: ${t.outcome}`];
  if (t.cls) parts.push(`class=${t.cls}`);
  if (t.code) parts.push(`code=${t.code}`);
  if (t.status != null) parts.push(`status=${t.status}`);
  if (t.charged) parts.push(`charged=${t.charged}`);
  parts.push(`via=${t.via}`, `for=${t.purpose}`);
  return parts.join(" ");
}

const brand = (via: PaypalVia) => (via === "venmo" ? "Venmo" : "PayPal");

/** No money moved. "Try a card" only where this site takes cards. */
export function notChargedSentence(via: PaypalVia, cardAvailable: boolean): string {
  return `${brand(via)} did not complete this payment. You were not charged. ${cardAvailable ? "Try a card, or try again." : "Try again."}`;
}

/** Money may have moved: check before paying again. */
export function unsureSentence(via: PaypalVia): string {
  return `We couldn't confirm this payment with ${brand(via)}. Check your ${brand(via)} account before you try again, so you aren't charged twice.`;
}

/** A capture PayPal accepted but holds (task 124): a bank payment still clearing, or PayPal's review. */
export type PaypalHeld = "echeck" | "review";

/** The hold in our capture route's success answer, if any (capture/route.ts). */
export function captureHeld(body: unknown): PaypalHeld | null {
  const held = (body as { held?: unknown } | null)?.held;
  return held === "echeck" || held === "review" ? held : null;
}

/** What every done view shows, in place of its success words, for a held payment. */
export function heldSentence(held: PaypalHeld): string {
  return held === "echeck"
    ? "PayPal is holding this until your bank payment clears, usually a few days. It shows up here when it does. You do not need to send it again."
    : "PayPal is reviewing this payment. It shows up here when PayPal releases it. You do not need to send it again.";
}

/** What our capture route's answer says about money (capture/route.ts): 400/429/503 are ours and
 *  PayPal was never asked; a 502 carries `charged`; anything else, or no answer, is unknown. */
export function captureCharged(status: number | null, body: unknown): "no" | "unknown" {
  if (status === 400 || status === 429 || status === 503) return "no";
  if (status === 502 && (body as { charged?: unknown } | null)?.charged === "no") return "no";
  return "unknown";
}
