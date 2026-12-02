// Whether a tip card wears the tipper's account. The tip page's name box is prefilled with the
// account's name; left as it is (or blank) the card is the account's — badges, picture, name
// colour and style, the user-card click. A different typed name is the tipper's choice not to be
// that account in public, so the card is PLAIN: the typed name and nothing that ties it to them.
// Anonymous shows no name at all. ADR 0145.
//
// "Hide my username styling" (ADR 0150): a signed-in tipper may also ask for the plain card under
// their OWN name. `hideStyling` makes the card plain whatever the name — the same plain shape a
// typed name gets, so nothing downstream (stream-api, history, pins, the overlay) needs a second
// rule. It is a presentation choice only: the payer still rides as `payerMatrixId`.
//
// The money record is not touched: a plain card's payer travels as `payerMatrixId`, which
// stream-api puts on the ledger and the persisted row (refunds, statements, a moderator's reach)
// and never on the card (stream-api/alert.js donationPayer).
//
// Pure, no imports beyond chatMsg.ts: both billing paths and node --test load it directly.
import { normalizeUsername } from "./chatMsg.ts";

type Look = { username: string; usernameColor: string | null; usernameStyle: object | null };

function sameName(a: string, b: string): boolean {
  return normalizeUsername(a.trim()) === normalizeUsername(b.trim());
}

/**
 * The rule. `accountName` is the name the account shows (display name, else its localpart).
 * Fails toward plain: a rename between checkout and payment, or a failed lookup, is plain.
 * @test-only exported so tipCardIdentity.test.ts can drive the rule alone; callers use
 * tipCardIdentity / persistedTipWearsAccount, which apply it.
 */
export function tipWearsIdentity(a: { anonymous: boolean; matrixId: string | null; shownName: string | null | undefined; accountName: string | null | undefined }): boolean {
  if (a.anonymous || !a.matrixId || !a.accountName) return false;
  const shown = (a.shownName ?? "").trim();
  return shown === "" || sameName(shown, a.accountName);
}

/**
 * The identity fields of a donation card for /chat/event. `shownName` is the name recorded for
 * the tip (tipDisplayNameServer.ts); `identity` the account's look (chatIdentity.ts), null when
 * there is no account or it was not looked up.
 */
export function tipCardIdentity(a: { anonymous: boolean; matrixId: string | null; shownName: string | null; identity: Look | null; hideStyling?: boolean }) {
  const wears = a.hideStyling !== true && tipWearsIdentity({ anonymous: a.anonymous, matrixId: a.matrixId, shownName: a.shownName, accountName: a.identity?.username });
  const typed = (a.shownName ?? "").trim();
  if (wears && a.identity) {
    return {
      donor: typed || a.identity.username,
      donorMatrixId: a.matrixId,
      payerMatrixId: null,
      tipIdentity: "account" as const,
      anonymous: false,
      usernameColor: a.identity.usernameColor,
      usernameStyle: a.identity.usernameStyle,
    };
  }
  // Hidden styling keeps the tipper's own NAME: a blank box (an account with no display name)
  // shows the account's name as plain text, never "Anonymous" — hiding the look is not anonymity.
  const ownName = a.hideStyling === true && a.matrixId && a.identity ? a.identity.username : "";
  return {
    donor: a.anonymous ? "Anonymous" : typed || ownName || "Anonymous",
    donorMatrixId: null,
    payerMatrixId: a.anonymous ? null : a.matrixId,
    tipIdentity: "plain" as const,
    anonymous: a.anonymous,
    usernameColor: null,
    usernameStyle: null,
  };
}

/**
 * Whether a persisted tip card, read back (history, a pin), wears its row's account. The choice
 * stream-api recorded (`tipIdentity`) wins; a card from before it was recorded takes the same
 * rule against the account's name now — its row's matrix_id is there either way.
 * `accountName`: the account's name as the reader has it (display name, else the matrix id).
 */
export function persistedTipWearsAccount(card: Record<string, unknown>, account: { matrixId: string | null; accountName: string | null | undefined }): boolean {
  if (!account.matrixId || card.anonymous === true) return false;
  if (card.tipIdentity === "account") return true;
  if (card.tipIdentity === "plain") return false;
  const shown = typeof card.username === "string" ? card.username : "";
  return tipWearsIdentity({ anonymous: false, matrixId: account.matrixId, shownName: shown, accountName: account.accountName });
}

/**
 * Whether a tip's checkout request asks for "Hide my username styling" (ADR 0150). Both tip
 * routes (donate, PayPal order) read the body through this one rule: only a literal `true`, only
 * from a signed-in tipper (a guest's card is plain already), and never beside anonymous (which
 * shows no name at all). Presentation only — it never reaches an amount.
 */
export function hideStylingRequested(raw: unknown, a: { matrixId: string | null; anonymous: boolean }): boolean {
  return raw === true && !!a.matrixId && !a.anonymous;
}
