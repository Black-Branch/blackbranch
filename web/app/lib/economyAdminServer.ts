// The admin's read-only view of points and the store (Admin Panel → Payments → Points and store,
// task 87): the server half. READ-ONLY: SELECTs only, no ledger write, no price, no grant —
// economyAdminWiring.test.ts holds this file to that. Admin-only is the route's check
// (api/admin/economy), not this module's.
//
// Balances are folded from site.coin_ledger (SUM of delta per wallet) — never a cached column, never
// site.coin_wallets — and the circulation totals are the provenance fold the product already runs
// (attributeAllWallets under PRODUCT_DRAIN). The store is the ledger's spend rows by sink.
//
// Names are site identities: the account's typed display name, else its account id. Never a payment
// name (ADR 0027), and nothing here reads a payment table.
import type { PoolClient } from "pg";
import { attributeAllWallets } from "./coinProvenanceServer.ts";
import { PRODUCT_DRAIN } from "./coinProvenance.ts";
import {
  BALANCE_PAGE, circulationTotals, likePattern, periodStart, storeItemLabel, walletMark,
  type BalanceQuery, type BalanceRow, type EconomyTotals, type StorePeriod, type StoreRow,
} from "./economyAdmin.ts";

type Db = Pick<PoolClient, "query">;

/** The house accounts: the instance's staff ids (streamer, bot, House accounts) and every bot.
 *  Empty and missing ids are dropped here, so the SQL never sees a NULL in its list. */
export async function readHouseIds(db: Db, staff: readonly (string | null | undefined)[]): Promise<string[]> {
  const { rows } = await db.query<{ matrix_id: string }>(`SELECT matrix_id FROM site.users WHERE is_bot`);
  return [...new Set([...staff, ...rows.map((r) => r.matrix_id)])].filter((s): s is string => typeof s === "string" && s !== "");
}

// Every account and every wallet: an account with no ledger rows reads 0; a deleted account is kept
// only while its wallet is not zero (deletion forfeits it to zero, so normally never).
// `granted` = ever received a positive admin_adjust (isHouseWallet, as SQL).
const PEOPLE = `
  WITH sums AS (
    SELECT matrix_id, SUM(delta)::bigint AS balance, bool_or(kind = 'admin_adjust' AND delta > 0) AS granted
    FROM site.coin_ledger GROUP BY matrix_id
  ), people AS (
    SELECT COALESCE(u.matrix_id, s.matrix_id) AS matrix_id,
           COALESCE(NULLIF(u.display_name, ''), u.matrix_id, s.matrix_id) AS name,
           COALESCE(s.balance, 0) AS balance,
           COALESCE(s.granted, false) AS granted
    FROM site.users u FULL JOIN sums s ON s.matrix_id = u.matrix_id
    WHERE u.deleted_at IS NULL OR COALESCE(s.balance, 0) <> 0
  )
  SELECT * FROM people WHERE $1::text IS NULL OR name ILIKE $1 ESCAPE '\\' OR matrix_id ILIKE $1 ESCAPE '\\'`;

// Whitelisted: the only text that reaches ORDER BY. Ties break by name, then id, so a page is stable.
// COLLATE "C": the same order on every database (production is C.UTF-8, a test database en_US).
const ORDER: Record<`${BalanceQuery["sort"]}:${BalanceQuery["dir"]}`, string> = {
  "balance:desc": `balance DESC, lower(name) COLLATE "C" ASC, matrix_id ASC`,
  "balance:asc": `balance ASC, lower(name) COLLATE "C" ASC, matrix_id ASC`,
  "name:asc": `lower(name) COLLATE "C" ASC, matrix_id ASC`,
  "name:desc": `lower(name) COLLATE "C" DESC, matrix_id DESC`,
};

/** One page of balances, searched by name or account id, sorted by balance or name. */
export async function readBalances(db: Db, bq: BalanceQuery, house: readonly string[], pageSize = BALANCE_PAGE): Promise<{ rows: BalanceRow[]; total: number; page: number; pageSize: number }> {
  const like = likePattern(bq.q);
  const [list, count] = await Promise.all([
    db.query<{ matrix_id: string; name: string; balance: string; granted: boolean }>(
      `${PEOPLE} ORDER BY ${ORDER[`${bq.sort}:${bq.dir}`]} LIMIT $2 OFFSET $3`, [like, pageSize, bq.page * pageSize]),
    db.query<{ n: string }>(`SELECT count(*) AS n FROM (${PEOPLE}) p`, [like]),
  ]);
  const houseSet = new Set(house);
  return {
    rows: list.rows.map((r) => ({
      matrixId: r.matrix_id, name: r.name, balance: Number(r.balance),
      mark: walletMark({ granted: r.granted, house: houseSet.has(r.matrix_id) }),
    })),
    total: Number(count.rows[0]?.n ?? 0), page: bq.page, pageSize,
  };
}

/** The circulation picture: every wallet folded the way the product folds it, owner and house
 *  wallets named (by site identity) and left out. */
export async function readTotals(db: Db, house: readonly string[]): Promise<EconomyTotals> {
  const t = circulationTotals(await attributeAllWallets(PRODUCT_DRAIN, db), new Set(house));
  const ids = t.left.map((w) => w.matrixId);
  const { rows } = ids.length
    ? await db.query<{ matrix_id: string; name: string | null }>(`SELECT matrix_id, NULLIF(display_name, '') AS name FROM site.users WHERE matrix_id = ANY($1::text[])`, [ids])
    : { rows: [] as { matrix_id: string; name: string | null }[] };
  const names = new Map(rows.map((r) => [r.matrix_id, r.name]));
  const left = t.left
    .map((w) => ({ ...w, name: names.get(w.matrixId) ?? w.matrixId }))
    .sort((a, b) => a.matrixId.localeCompare(b.matrixId));
  return { ...t, left };
}

/** The store over a period: per item (a badge and a name style each its own row), how many times it
 *  was bought, by how many different people, the points spent and the last time. A spend that was
 *  paid back (its refund row names it) was not a purchase. Owner and house buys are left out, as
 *  from every total. NOT EXISTS, not NOT IN: a NULL in the house list must not empty the answer. */
export async function readStore(db: Db, period: StorePeriod, house: readonly string[], now: Date): Promise<StoreRow[]> {
  const { rows } = await db.query<{ sink: string; item: string | null; times: string; people: string; spent: string; last_at: Date }>(
    `WITH house AS (
       SELECT matrix_id FROM site.coin_ledger WHERE kind = 'admin_adjust' AND delta > 0
       UNION SELECT unnest($2::text[])
     )
     SELECT l.sink,
            CASE l.sink WHEN 'badge' THEN l.meta->>'badge_id' WHEN 'style' THEN l.meta->>'style_id' END AS item,
            count(*) AS times, count(DISTINCT l.matrix_id) AS people, -SUM(l.delta) AS spent, max(l.created_at) AS last_at
     FROM site.coin_ledger l
     WHERE l.kind = 'spend'
       AND ($1::timestamptz IS NULL OR l.created_at >= $1)
       AND NOT EXISTS (SELECT 1 FROM house h WHERE h.matrix_id = l.matrix_id)
       AND NOT EXISTS (SELECT 1 FROM site.coin_ledger r WHERE r.kind = 'refund' AND r.ref = 'refund:spend:' || l.id)
     GROUP BY 1, 2
     ORDER BY spent DESC, l.sink, item`,
    [periodStart(period, now), [...house]]);
  const badgeIds = [...new Set(rows.filter((r) => r.sink === "badge" && r.item && /^\d+$/.test(r.item)).map((r) => r.item!))];
  const badges = badgeIds.length
    ? (await db.query<{ id: string; name: string }>(`SELECT id::text AS id, name FROM site.badges WHERE id = ANY($1::bigint[])`, [badgeIds])).rows
    : [];
  const badgeNames = Object.fromEntries(badges.map((b) => [b.id, b.name]));
  return rows.map((r) => ({
    sink: r.sink ?? "store", item: r.item, label: storeItemLabel(r.sink ?? "store", r.item, badgeNames),
    times: Number(r.times), people: Number(r.people), spent: Number(r.spent), lastAt: new Date(r.last_at).toISOString(),
  }));
}
