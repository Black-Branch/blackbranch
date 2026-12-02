// The admin's read-only view of points and the store (Admin Panel → Payments → Points and store,
// task 87): the pure half. What a request may ask for, how a search becomes a LIKE pattern, how a
// wallet is marked, what "in circulation" means and what a store item is called.
//
// The words are coins.md's: circulation is what PARTICIPANTS hold. An owner wallet (one that was
// ever granted points — isHouseWallet) and a house account (the streamer, the bot and the House
// accounts card's list, or any bot) are an exemption from cost, not value in the economy: each is
// named and left out of every total, never netted out silently.
//
// What this never holds: a ranking of people by money paid, or any sum of one person's payments
// (task 81 removed lifetime support totals on purpose). A balance is points held now; "bought" is
// only ever a total over everyone.
//
// `.ts` extension on relative imports: node --test loads this module directly.
import {
  earnedBalance, isHouseWallet, moneyBacked, splitTotal, type Attribution,
} from "./coinProvenance.ts";
import { styleById } from "./usernameStyles.ts";

/** Rows on one page of the balances list. */
export const BALANCE_PAGE = 50;
const MAX_PAGE = 10_000;
const MAX_QUERY = 64;

export type BalanceSort = "balance" | "name";
export type SortDir = "asc" | "desc";
export type BalanceQuery = { q: string; sort: BalanceSort; dir: SortDir; page: number };

/** A balances request as the route reads it: anything unknown falls back, so nothing a person
 *  types ever reaches the SQL's ORDER BY. A name sort starts A→Z, a balance sort largest first. */
export function parseBalanceQuery(p: URLSearchParams): BalanceQuery {
  const sort: BalanceSort = p.get("sort") === "name" ? "name" : "balance";
  const d = p.get("dir");
  const dir: SortDir = d === "asc" || d === "desc" ? d : sort === "name" ? "asc" : "desc";
  const n = Number(p.get("page") ?? 0);
  const page = Number.isInteger(n) && n > 0 ? Math.min(n, MAX_PAGE) : 0;
  const q = [...(p.get("q") ?? "").trim()].slice(0, MAX_QUERY).join("");
  return { q, sort, dir, page };
}

/** A search as an ILIKE pattern (… ESCAPE '\'): the text matches itself, % _ and \ included.
 *  Empty = no search (null). */
export function likePattern(q: string): string | null {
  if (!q) return null;
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export type StorePeriod = "7d" | "30d" | "all";

export function parsePeriod(s: string | null | undefined): StorePeriod {
  return s === "7d" || s === "all" ? s : "30d";
}

/** Where a period starts, or null for all time. */
export function periodStart(p: StorePeriod, now: Date): Date | null {
  if (p === "all") return null;
  const days = p === "7d" ? 7 : 30;
  return new Date(now.getTime() - days * 86_400_000);
}

export type WalletMark = "owner" | "house" | null;

/** Owner first: a granted wallet is an owner's whatever else it is. */
export function walletMark(w: { granted: boolean; house: boolean }): WalletMark {
  return w.granted ? "owner" : w.house ? "house" : null;
}

type Folded = Pick<Attribution, "split" | "debt" | "grantsReceived"> & { matrixId: string };

export type CirculationTotals = {
  /** Points participants hold: earned + bought (coins.md's "in circulation"). */
  circulation: number;
  /** Earned watching and taking part, legacy market winnings included (earnedBalance). */
  earned: number;
  /** Bought with money: top-ups and tips (moneyBacked). A total over everyone, never per person. */
  bought: number;
  /** Points wallets below zero owe after a refund or dispute took bought points back. */
  owed: number;
  /** Participant wallets counted. */
  participants: number;
  /** The wallets left out, each named with why. */
  left: { matrixId: string; mark: Exclude<WalletMark, null> }[];
};

/** The circulation picture from every wallet folded under PRODUCT_DRAIN. `house` = the house
 *  accounts and bots (owner wallets are found from the fold itself). */
export function circulationTotals(wallets: readonly Folded[], house: ReadonlySet<string>): CirculationTotals {
  const t: CirculationTotals = { circulation: 0, earned: 0, bought: 0, owed: 0, participants: 0, left: [] };
  for (const w of wallets) {
    const mark = walletMark({ granted: isHouseWallet(w), house: house.has(w.matrixId) });
    if (mark) { t.left.push({ matrixId: w.matrixId, mark }); continue; }
    t.participants++;
    t.circulation += splitTotal(w.split);
    t.earned += earnedBalance(w.split);
    t.bought += moneyBacked(w.split);
    t.owed += w.debt;
  }
  return t;
}

/** The store's items in words, by the spend's sink (coins.ts SPEND_SINKS). */
const SINK_LABEL: Readonly<Record<string, string>> = {
  sticker: "Sticker", sticker_boost: "Sticker boost", highlight: "Highlight a message",
  tts: "Read a message aloud", badge_slot: "Extra badge slot", sound: "Sound",
  // Retired; its rows are history.
  cheer: "Cheer (retired)",
};

/** One store row's name: a badge and a name style by their own name (else their id). */
export function storeItemLabel(sink: string, item: string | null, badgeNames: Readonly<Record<string, string>>): string {
  if (sink === "badge") return item && badgeNames[item] ? `Badge: ${badgeNames[item]}` : `Badge #${item ?? "?"}`;
  if (sink === "style") return `Name style: ${(item && styleById(item)?.label) || item || "?"}`;
  return SINK_LABEL[sink] ?? sink;
}

/** One member in the balances list. */
export type BalanceRow = { matrixId: string; name: string; balance: number; mark: WalletMark };

/** The circulation totals as the page reads them: the wallets left out carry their site name. */
export type EconomyTotals = Omit<CirculationTotals, "left"> & { left: { matrixId: string; name: string; mark: "owner" | "house" }[] };

/** One store item over a period. `lastAt` is ISO. */
export type StoreRow = { sink: string; item: string | null; label: string; times: number; people: number; spent: number; lastAt: string };
