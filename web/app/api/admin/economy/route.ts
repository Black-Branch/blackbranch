import { type NextRequest } from "next/server";
import pool from "@/lib/db";
import { requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { staffMatrixIds } from "@/app/lib/staff";
import { parseBalanceQuery, parsePeriod } from "@/app/lib/economyAdmin";
import { readBalances, readHouseIds, readStore, readTotals } from "@/app/lib/economyAdminServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/economy?part=balances&q=&sort=balance|name&dir=asc|desc&page=N — one page of members' balances
// GET /api/admin/economy?part=totals                                           — in circulation: earned vs bought
// GET /api/admin/economy?part=store&period=7d|30d|all                          — what the store sold
// ADMIN ONLY, checked here. READ-ONLY: nothing here writes, prices or grants (economyAdminServer.ts).
// Balances are bookkeeping for whoever runs the site, never shown to members, never ordered by
// money paid; no number here is a sum of one person's payments.
export async function GET(req: NextRequest) {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const p = req.nextUrl.searchParams;
  const headers = { "Cache-Control": "no-store" };
  try {
    const house = await readHouseIds(pool, [...staffMatrixIds()]);
    const part = p.get("part");
    if (part === "balances") return Response.json(await readBalances(pool, parseBalanceQuery(p), house), { headers });
    if (part === "totals") return Response.json(await readTotals(pool, house), { headers });
    if (part === "store") {
      const period = parsePeriod(p.get("period"));
      return Response.json({ period, items: await readStore(pool, period, house, new Date()) }, { headers });
    }
    return Response.json({ error: "part must be balances, totals or store" }, { status: 400, headers });
  } catch {
    return Response.json({ error: "Could not read the ledger — try again." }, { status: 503, headers });
  }
}
