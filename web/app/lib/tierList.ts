// The install's tier list (`billing.tiers`), as data: what a tier is, what it can unlock, and the
// one parser every reader uses. Pure — the Admin Panel's Tiers place, the settings route's guard
// and the server's tiers.ts all read a value through parseTierList.
//
// A tier's id is minted once and never edited: records, gifts and the Patreon map point at it, so a
// rename, a move or a new tier moves nobody. `supporter` keeps its id and is always in the list: a
// gift gives it. Rank = position in the list, lowest first.

/** What a tier can unlock, one tick each. A later perk is one more entry here. (A custom name color
 *  is open to everyone today, so it is no tick: whether to gate it is the owner's call.) */
export const PERKS = ["badge", "chat", "polls", "rooms", "automodSkip"] as const;
export type Perk = (typeof PERKS)[number];

export const PERK_LABELS: Readonly<Record<Perk, string>> = {
  badge: "Badge",
  chat: "Faster chat",
  polls: "Start polls",
  rooms: "Tier rooms",
  automodSkip: "Skips automod",
};

/** The gift tier's id: always in the list. */
export const SUPPORTER_ID = "supporter";

export type TierDef = {
  id: string;
  name: string;
  /** The Stripe Price id (price_…); null = for `supporter`, the stripe.supporterPriceId setting. */
  priceId: string | null;
  /** The badge holders wear; null = the Subscriber badge. */
  badgeId: number | null;
  perks: Perk[];
  /** Hidden from new sign-ups; holders keep it. */
  hidden: boolean;
};

const DEFAULT_SUPPORTER: TierDef = Object.freeze({
  id: SUPPORTER_ID, name: "Supporter", priceId: null, badgeId: null,
  perks: [...PERKS], hidden: false,
}) as TierDef;

const ID = /^[a-z][a-z0-9_]{0,31}$/;
const PRICE = /^price_[A-Za-z0-9]{1,100}$/;
const MAX_TIERS = 20;
const MAX_NAME = 40;

/** One entry, checked; null when it is not a tier. */
function parseEntry(v: unknown): TierDef | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !ID.test(o.id)) return null;
  const name = typeof o.name === "string" ? o.name.trim().slice(0, MAX_NAME) : "";
  if (!name) return null;
  const priceId = typeof o.priceId === "string" && PRICE.test(o.priceId.trim()) ? o.priceId.trim() : null;
  const badgeId = Number.isInteger(o.badgeId) && (o.badgeId as number) > 0 ? (o.badgeId as number) : null;
  const perks = Array.isArray(o.perks) ? PERKS.filter((p) => (o.perks as unknown[]).includes(p)) : [];
  return { id: o.id, name, priceId, badgeId, perks, hidden: o.hidden === true };
}

/** The `billing.tiers` value (JSON text or the array), checked. Unset or unreadable = exactly the
 *  one Supporter tier. A bad entry or a repeated id is dropped; a list without `supporter` gets the
 *  default one in front (a gift gives it). */
export function parseTierList(raw: unknown): TierDef[] {
  let v: unknown = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return [{ ...DEFAULT_SUPPORTER, perks: [...DEFAULT_SUPPORTER.perks] }]; }
  }
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_TIERS) return [{ ...DEFAULT_SUPPORTER, perks: [...DEFAULT_SUPPORTER.perks] }];
  const out: TierDef[] = [];
  const seen = new Set<string>();
  for (const e of v) {
    const t = parseEntry(e);
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  if (!seen.has(SUPPORTER_ID)) out.unshift({ ...DEFAULT_SUPPORTER, perks: [...DEFAULT_SUPPORTER.perks] });
  return out;
}

/** Why a list cannot be saved as it is, or null. The structural rules only; who holds a tier is
 *  the server's question (tierGuard.ts). */
export function tierListProblem(raw: unknown): string | null {
  let v: unknown = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return "Unreadable tier list"; }
  }
  if (!Array.isArray(v) || v.length === 0) return "No tiers";
  if (v.length > MAX_TIERS) return `Over ${MAX_TIERS} tiers`;
  const ids = new Set<string>();
  const prices = new Set<string>();
  for (const e of v) {
    const t = parseEntry(e);
    if (!t) return "A tier without a name";
    if (ids.has(t.id)) return "Duplicate tier id";
    ids.add(t.id);
    const rawPrice = (e as { priceId?: unknown }).priceId;
    if (rawPrice != null && rawPrice !== "" && !t.priceId) return `${t.name}: not a price_ id`;
    if (t.priceId) {
      if (prices.has(t.priceId)) return "Two tiers, one price";
      prices.add(t.priceId);
    }
  }
  if (!ids.has(SUPPORTER_ID)) return "Supporter is required";
  return null;
}

/** The pairs (lower, higher) where the higher tier unlocks a perk the lower one has. */
export function lessThanBelow(list: readonly TierDef[]): { lower: string; higher: string; perks: Perk[] }[] {
  const out: { lower: string; higher: string; perks: Perk[] }[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const missing = list[i]!.perks.filter((p) => !list[j]!.perks.includes(p));
      if (missing.length) out.push({ lower: list[i]!.id, higher: list[j]!.id, perks: missing });
    }
  }
  return out;
}

/** A new tier's id: minted once, never edited. */
export function mintTierId(taken: Iterable<string>, rand: () => number = Math.random): string {
  const have = new Set(taken);
  for (;;) {
    const id = `t_${Math.floor(rand() * 36 ** 6).toString(36).padStart(6, "0")}`;
    if (!have.has(id)) return id;
  }
}
