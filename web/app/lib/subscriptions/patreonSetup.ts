// The Patreon setup card's two guards (task 85). Pure, no imports: instanceAdminServer.ts runs the
// first at Save, the tiers route (the Patreon perks card) says the second.
//
// Why: on one install the value saved as the creator refresh token was the client secret, so every
// membership read was refused (401) and the card did not say why. Patreon's client page shows four
// values side by side (Client ID, Client Secret, Creator's Access Token, Creator's Refresh Token).

/** The three values of one Patreon client, which must all differ. */
const PAIR = {
  "patreon.clientId": "the client id",
  "patreon.clientSecret": "the client secret",
  "patreon.creatorRefreshToken": "the creator refresh token",
} as const;
type PairKey = keyof typeof PAIR;
const isPair = (k: string): k is PairKey => Object.prototype.hasOwnProperty.call(PAIR, k);

const WHERE = "on your client's page (Patreon → the developer portal → My Clients)";
const RIGHT = { "patreon.creatorRefreshToken": `Copy the value labeled Creator's Refresh Token ${WHERE}.` } as const;

const NAME: Record<PairKey, string> = {
  "patreon.clientId": "Client ID",
  "patreon.clientSecret": "Client Secret",
  "patreon.creatorRefreshToken": "Creator's Refresh Token",
};

/** Saving `value` under `key` would put a value another box already holds into this one: the one
 *  sentence that says what to do, else null. `read` gives each key's saved value; `again`: the owner
 *  pressed Save on this same value for this same box a moment ago, after this refusal.
 *
 *  A saved value that is already known to be wrong never blocks a correction (the reviewer's
 *  "trap"): one another box shares with the THIRD box (two boxes hold one value: at least one is
 *  wrong, and nothing tells which), or one this box holds too (the value being replaced here). That
 *  leaves one wrong state nothing in the boxes can tell from a slip of the paste: two boxes holding
 *  each other's values (a swap). So a value another box holds is refused at the first press, from
 *  any state, and saved at the second press of the same value — the sentence says so. In a swap that
 *  is the way out (the boxes then hold one value twice, and the other box's right value saves at
 *  once). From the right state it re-creates the mistake this guard exists for, if the owner insists:
 *  an informed choice, and the Patreon perks card then says which value Patreon refused. */
export function patreonPairRefusal(key: string, value: unknown, read: (key: string) => string | null, { again = false }: { again?: boolean } = {}): string | null {
  if (!isPair(key) || typeof value !== "string" || !value.trim()) return null;
  const v = value.trim();
  const saved = (k: PairKey) => read(k)?.trim() || null;
  const keys = Object.keys(PAIR) as PairKey[];
  const mine = saved(key);
  for (const other of keys) {
    if (other === key || saved(other) !== v) continue;
    const third = keys.find((k) => k !== key && k !== other)!;
    if (saved(third) === v || mine === v) continue;
    if (again) continue;
    return `Not saved: this is the value already saved as ${PAIR[other]}, so copy the one labeled ${NAME[key]} ${WHERE} and paste that here instead. Only if the two were saved the wrong way round, press Save again to keep this one here, then save ${PAIR[other]} in its own box.`;
  }
  return null;
}

/** OAuth's fixed error codes (RFC 6749 §5.2) — the only words of Patreon's a refusal keeps. */
export const OAUTH_ERROR_CODES = ["invalid_request", "invalid_client", "invalid_grant", "unauthorized_client", "unsupported_grant_type", "invalid_scope"] as const;
export type OAuthErrorCode = (typeof OAUTH_ERROR_CODES)[number];

/** What the Patreon card says after Patreon refused: which value, from the fixed code. */
export function patreonRefusalWords(e: { code: OAuthErrorCode | null }): string {
  if (e.code === "invalid_grant") {
    return `Patreon refused the creator refresh token (invalid_grant): it is not this client's, or it was used up. ${RIGHT["patreon.creatorRefreshToken"]} Paste it into the Patreon creator refresh token below.`;
  }
  if (e.code === "invalid_client" || e.code === "unauthorized_client") {
    return `Patreon refused the client id or the client secret (${e.code}). Check both below against the Client ID and Client Secret ${WHERE}.`;
  }
  return "Patreon refused the client or the creator token. Check them in the Patreon card below, or paste a new creator refresh token.";
}
