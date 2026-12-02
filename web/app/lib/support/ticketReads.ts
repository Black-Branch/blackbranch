// The Admin Panel's support-ticket reads beyond the open list (task 87, item 2): one ticket by its
// number, open or resolved, and the most recently resolved. SELECTs only; the route checks the admin.
import type { PoolClient } from "pg";

type Db = Pick<PoolClient, "query">;

/** The columns every ticket list reads: who is the account's typed name, else its account id. */
export const TICKET_COLS = `t.id, t.kind, t.body, t.transcript, t.created_at, t.status, t.resolved_at,
              COALESCE(u.display_name, t.matrix_id) AS who`;

/** One ticket by its number, or null. */
export async function readTicket(db: Db, id: number): Promise<Record<string, unknown> | null> {
  const { rows } = await db.query(
    `SELECT ${TICKET_COLS} FROM site.support_tickets t LEFT JOIN site.users u ON u.matrix_id = t.matrix_id WHERE t.id = $1`, [id]);
  return rows[0] ?? null;
}

/** The 50 most recently resolved, newest first. */
export async function readResolvedTickets(db: Db): Promise<Record<string, unknown>[]> {
  const { rows } = await db.query(
    `SELECT ${TICKET_COLS} FROM site.support_tickets t LEFT JOIN site.users u ON u.matrix_id = t.matrix_id
     WHERE t.status = 'resolved' ORDER BY t.resolved_at DESC NULLS LAST, t.id DESC LIMIT 50`);
  return rows;
}
