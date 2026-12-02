// @test-only test infrastructure — the site.ledger_credits rows a FAKE pool keeps, not product code.
//
// Since the task 108 fix round a credit with no row is never sent (ledgerCredits.ts current()), and
// owe() needs the row its INSERT returns. A unit test that runs a webhook handler over a fake pool
// answers those statements from this small store, so the handler sends what is stored, as it does
// against a real database (where ledgerCredits.db.test.ts and ledgerCreditsOwedActions.db.test.ts run).
type Row = Record<string, unknown>;
type Stored = { payload: Row | null; paid_at: Date; delivered_at: Date | null; refused_at: Date | null; settled_at: null };

/** @test-only an answer for the ledger's own statements, or null for any other statement. */
export function fakeLedgerRows(): (sql: string, params?: unknown[]) => { rows: Row[]; rowCount: number } | null {
  const ledger = new Map<string, Stored>();
  return (sql, params = []) => {
    const id = String(params[0]);
    if (/^\s*INSERT INTO site\.ledger_credits/.test(sql)) {
      const had = ledger.get(id);
      if (!had) ledger.set(id, { payload: JSON.parse(String(params[2])), paid_at: params[5] as Date, delivered_at: null, refused_at: null, settled_at: null });
      return { rows: [{ ...ledger.get(id)!, inserted: !had }], rowCount: 1 };
    }
    if (/^\s*SELECT payload, paid_at, delivered_at, refused_at, settled_at FROM site\.ledger_credits WHERE spend_id = \$1/.test(sql)) {
      const r = ledger.get(id);
      return { rows: r ? [r] : [], rowCount: r ? 1 : 0 };
    }
    if (/^\s*UPDATE site\.ledger_credits SET delivered_at = now\(\)/.test(sql)) {
      const r = ledger.get(id);
      if (!r || r.delivered_at) return { rows: [], rowCount: 0 };
      Object.assign(r, { delivered_at: new Date(), payload: null });
      return { rows: [{ settled_by: null }], rowCount: 1 };
    }
    return null;
  };
}
