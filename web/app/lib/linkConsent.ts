// The two named consent rules, both from config/public-id.mjs. noOptOutSql: THE rule for showing a
// canonical's cross-platform link (the same text stream-api's sponsor pool uses). accountShowsLinkSql:
// the narrow one, for one self-claimed link only (the Discord look). Every web reader of
// site.users.show_links goes through one of them (linkConsent.test.ts holds each to the one it names). Pure.
import { PUBLIC_ID } from "./publicId.generated.mjs";
import { NATIVE_SQL } from "./nativePlatform.ts";

/** SQL: no site account linked to `canonicalExpr` (by either link table) has show_links off.
 *  `canonicalExpr` is developer-written SQL (a column or a placeholder) — never input. */
export function noOptOutSql(canonicalExpr: string): string {
  return PUBLIC_ID.noOptOutSql(canonicalExpr, NATIVE_SQL);
}

/** SQL: the account `accountExpr` itself shows its links (and is not deleted) — the second, narrower
 *  rule (config/public-id.mjs accountShowsLinkSql), ONLY for showing one link the person made through
 *  that platform's own sign-in (the Discord look, discordPuppets.ts), never a canonical's identities.
 *  `accountExpr` is developer-written SQL — never input. */
export function accountShowsLinkSql(accountExpr: string): string {
  return PUBLIC_ID.accountShowsLinkSql(accountExpr);
}
