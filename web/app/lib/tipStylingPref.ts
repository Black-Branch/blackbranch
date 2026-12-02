// The tip page's remembered "Hide my username styling" choice (ADR 0150): one boolean per ACCOUNT,
// site.users.tip_hide_styling (v178). Not the settings blob — that one is per device class
// (site.user_settings), and k asked for the choice to follow the person, not the device.
//
// Read by GET /api/me/tip-styling (the box starts ticked), written by its PUT the moment the box is
// ticked or unticked. The tip itself carries its own copy of the choice (the Checkout Session's
// metadata, the PayPal pending row), so a later change here never restyles a tip already paid.
//
// Injectable query, no aliased imports: node --test drives it directly.
type Query = (sql: string, params: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;

/** @test-only exported so tipStylingPref.test.ts's fake query can tell the read from the save;
 *  createTipStylingPref below is the one caller. */
export const READ_TIP_STYLING_SQL = `SELECT tip_hide_styling FROM site.users WHERE matrix_id = $1 AND deleted_at IS NULL`;
/** @test-only exported so tipStylingPref.test.ts's fake query can tell the save from the read;
 *  createTipStylingPref below is the one caller. */
export const SAVE_TIP_STYLING_SQL =`UPDATE site.users SET tip_hide_styling = $2 WHERE matrix_id = $1 AND deleted_at IS NULL`;

export function createTipStylingPref(deps: { query: Query }) {
  return {
    /** The remembered choice; false for an unknown account or a failed read (the default is off). */
    async read(matrixId: string): Promise<boolean> {
      const r = await deps.query(READ_TIP_STYLING_SQL, [matrixId]).catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
      return r.rows[0]?.tip_hide_styling === true;
    },
    /** Remember the choice. Returns whether an account row took it. */
    async save(matrixId: string, hide: boolean): Promise<boolean> {
      const r = await deps.query(SAVE_TIP_STYLING_SQL, [matrixId, hide]);
      return (r.rowCount ?? 0) > 0;
    },
  };
}
