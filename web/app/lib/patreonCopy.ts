// The words a person reads about their Patreon link (task 71) — on Linked accounts and in the
// Support panel. Pure: a function of GET /api/billing/patreon's answer and a clock, so the copy is
// tested against fixed dates (patreonCopy.test.ts).
import type { PatreonStatus } from "./subscriptions/patreon.ts";

type Fmt = (d: Date) => string;
const defaultFmt: Fmt = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });

export type PatreonWords = {
  /** The one short line under "Patreon": the link's state (task 101: a button and one line). */
  line: string;
  /** Amber when something is not as the person would expect (declined, ended, paying twice). */
  warn: boolean;
  /** Show "Check again". */
  canCheck: boolean;
};

/** The state in a few words. Paying twice is the one line where money is lost, so it says where to
 *  cancel one. Before linking, the line is that a patron's real name is never shown — true to the
 *  code: the identity read asks Patreon for no name (patreonApi.ts), and a pledge alert uses the
 *  chosen username or "A patron" (stream-api webhooks.js dispatchPatreon). What linking does and
 *  when to press Check again are the wiki's. */
export function patreonWords(s: PatreonStatus, now: Date = new Date(), fmt: Fmt = defaultFmt): PatreonWords {
  // Not linked: the person is deciding whether to link, so the one line is the privacy promise
  // (true to the code, see above), and the Link button beside it says the state.
  if (!s.linkedAt) return { line: "Linking never shows your real name.", warn: false, canCheck: false };
  if (s.unlinking) return { line: "Unlinking — not finished yet", warn: true, canCheck: false };
  const m = s.membership;
  if (!m) return { line: "Linked · no membership yet", warn: false, canCheck: true };
  if (m.entitles) {
    if (s.payingTwice) return { line: "Paying twice — cancel one in Support.", warn: true, canCheck: true };
    const line = m.renews
      ? `Supporter through Patreon${m.periodEnd ? ` · renews ${fmt(new Date(m.periodEnd))}` : ""}`
      : `Supporter through Patreon until ${fmt(new Date(m.accessUntil ?? m.periodEnd ?? now.toISOString()))}`;
    return { line, warn: false, canCheck: true };
  }
  if (!s.perksOn) return { line: "Linked", warn: false, canCheck: false };
  if (m.status === "pending") return { line: "Linked · waiting for Patreon to confirm payment", warn: false, canCheck: true };
  if (m.status === "past_due") return { line: "Linked · payment declined on Patreon", warn: true, canCheck: true };
  if (m.status === "ended") return { line: "Linked · membership ended", warn: true, canCheck: true };
  if (!m.tier) return { line: "Linked · your tier gives no perks here", warn: false, canCheck: true };
  const ended = m.accessUntil ? fmt(new Date(m.accessUntil)) : null;
  return { line: `Linked · paid period ended${ended ? ` ${ended}` : ""}`, warn: true, canCheck: true };
}
