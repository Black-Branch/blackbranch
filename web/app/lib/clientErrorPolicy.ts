// Two rules for site.client_errors that one source needs (task 89, review S1 + S2), shared by the
// sender (clientError.ts) and the sink (api/client-error/route.ts). Pure; `.ts` extension for node --test.
//
//   S1 — the PayPal button's rows keep the page's PATH only. A row stores the address beside the
//        signed-in id, and a tip page's address can carry `?amount=50` (app/donate/amountParam.ts):
//        an amount beside a person is what these rows must never hold.
//   S2 — a person closing PayPal's window is recorded (`paypal cancel: …`, for the post-stream
//        read) but is normal behaviour, so it never counts toward the "Client errors bursting"
//        alarm. Real refusals keep a fingerprint per step and code (their message differs) and count.

/** The page address a row may keep: for `paypal`, the path alone (no query, no fragment). */
export function pageUrlFor(source: string, raw: string | null | undefined): string | null {
  if (raw == null) return null;
  if (source !== "paypal") return raw;
  try {
    return new URL(raw, "https://path.invalid").pathname;
  } catch {
    return null;
  }
}

/** Whether a report counts toward the burst alarm: everything but a PayPal cancel. */
export function countsTowardBurst(source: string, message: string): boolean {
  return !(source === "paypal" && message.startsWith("paypal cancel:"));
}

/** True the moment one fingerprint reaches `count` reports inside `windowMs` (once per crossing). */
export function createBurstCounter(count: number, windowMs: number): (fingerprint: string, now: number) => boolean {
  const hits = new Map<string, number[]>();
  return (fingerprint, now) => {
    const seen = (hits.get(fingerprint) ?? []).filter((t) => now - t < windowMs);
    seen.push(now);
    hits.set(fingerprint, seen);
    if (hits.size > 2000) {
      for (const [k, ts] of hits) {
        const last = ts[ts.length - 1];
        if (last === undefined || now - last >= windowMs) hits.delete(k);
      }
    }
    return seen.length === count;
  };
}
