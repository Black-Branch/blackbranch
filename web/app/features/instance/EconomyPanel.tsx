"use client";

// Admin Panel → Payments → Points and store (task 87): READ-ONLY bookkeeping for whoever runs the
// site. Three cards: what is in circulation (earned vs bought, in coins.md's words), each member's
// balance (searchable, sortable by balance or name, paged), and what the store sold over a period.
//
// Nothing here writes: no grant, no price, no ledger row. The route (api/admin/economy) checks the
// admin itself — this component being in the Admin Panel is not the guard. A balance is points held
// now; "bought" is only ever a total over everyone, never a person's payments, and nothing is ordered
// by money paid. Names are site identities.

import { useCallback, useEffect, useRef, useState } from "react";
import { getJson } from "@/app/lib/http";
import { currencyLabel } from "@/app/lib/currency";
import type { BalanceRow, BalanceSort, EconomyTotals, SortDir, StorePeriod, StoreRow } from "@/app/lib/economyAdmin";
import { card, h2, btn, input, chip, ago } from "./parts";

const n = (v: number) => Math.round(v).toLocaleString();
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—");
const MARK: Record<"owner" | "house", string> = { owner: "Owner", house: "House account" };
const pressed = (on: boolean) => `${btn} ${on ? "bg-surface-3 border-edge-bright" : ""}`;

function Totals() {
  const [t, setT] = useState<EconomyTotals | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    getJson<EconomyTotals>("/api/admin/economy?part=totals", { cache: "no-store" })
      .then(setT).catch(() => setErr("Could not read the ledger — try again."));
  }, []);
  return (
    <section className={card} aria-label="In circulation" data-economy-totals>
      <h2 className={h2}>In circulation</h2>
      {err && <p className="mt-2 text-xs text-secondary">{err}</p>}
      {!t && !err && <p role="status" className="mt-2 text-xs text-muted">Adding up…</p>}
      {t && (
        <>
          <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div data-total="circulation">
              <dt className="text-2xs text-muted">In circulation</dt>
              <dd className="text-sm font-semibold tabular-nums text-body">{currencyLabel(t.circulation)}</dd>
              <dd className="text-2xs text-muted">across {n(t.participants)} {t.participants === 1 ? "member" : "members"}</dd>
            </div>
            <div data-total="earned">
              <dt className="text-2xs text-muted">Earned</dt>
              <dd className="text-sm font-semibold tabular-nums text-body">{currencyLabel(t.earned)}</dd>
              <dd className="text-2xs text-muted">{pct(t.earned, t.circulation)} · watching and taking part</dd>
            </div>
            <div data-total="bought">
              <dt className="text-2xs text-muted">Bought</dt>
              <dd className="text-sm font-semibold tabular-nums text-body">{currencyLabel(t.bought)}</dd>
              <dd className="text-2xs text-muted">{pct(t.bought, t.circulation)} · top-ups and tips</dd>
            </div>
          </dl>
          {/* Owed back is a value with its name (task 103: why it happens is the wiki's). */}
          {t.owed > 0 && (
            <p className="mt-2 text-xs text-secondary" data-total="owed">
              Owed back: <span className="tabular-nums text-body">{currencyLabel(t.owed)}</span>
            </p>
          )}
          {t.left.length > 0 && (
            <p className="mt-2 text-xs text-secondary" data-left>
              Not counted:{" "}
              {t.left.map((w, i) => (
                <span key={w.matrixId}>{i > 0 && ", "}<span className="text-body">{w.name}</span> ({MARK[w.mark].toLowerCase()})</span>
              ))}.
            </p>
          )}
        </>
      )}
    </section>
  );
}

type BalancePage = { rows: BalanceRow[]; total: number; page: number; pageSize: number };

function Balances() {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<BalanceSort>("balance");
  const [dir, setDir] = useState<SortDir>("desc");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<BalancePage | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Only the newest request's answer is shown: a slow page must not land over a later search.
  const seq = useRef(0);
  const load = useCallback((query: string, s: BalanceSort, d: SortDir, p: number) => {
    const mine = ++seq.current;
    const qs = new URLSearchParams({ part: "balances", q: query, sort: s, dir: d, page: String(p) });
    getJson<BalancePage>(`/api/admin/economy?${qs}`, { cache: "no-store" })
      .then((r) => { if (mine === seq.current) { setData(r); setErr(null); } })
      .catch(() => { if (mine === seq.current) setErr("Could not read the balances — try again."); });
  }, []);
  // A search waits for a pause in typing; a sort or a page asks at once.
  useEffect(() => {
    const t = setTimeout(() => load(q, sort, dir, page), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, sort, dir, page, load]);

  const sortBy = (s: BalanceSort) => {
    if (s === sort) setDir(dir === "asc" ? "desc" : "asc");
    else { setSort(s); setDir(s === "name" ? "asc" : "desc"); }
    setPage(0);
  };
  const arrow = (s: BalanceSort) => (s === sort ? (dir === "asc" ? " ↑" : " ↓") : "");
  const from = data && data.total ? data.page * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, (data.page + 1) * data.pageSize) : 0;

  return (
    <section className={card} aria-label="Balances" data-economy-balances>
      <h2 className={h2}>Balances</h2>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input className={input} type="search" value={q} placeholder="Find a member"
          aria-label="Find a member by name" onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        <span className="text-2xs text-muted">Sort</span>
        <button type="button" className={pressed(sort === "balance")} aria-pressed={sort === "balance"} onClick={() => sortBy("balance")} data-sort="balance">Balance{arrow("balance")}</button>
        <button type="button" className={pressed(sort === "name")} aria-pressed={sort === "name"} onClick={() => sortBy("name")} data-sort="name">Name{arrow("name")}</button>
      </div>
      {err && <p className="mt-2 text-xs text-secondary">{err}</p>}
      {!data && !err && <p role="status" className="mt-2 text-xs text-muted">Loading balances…</p>}
      {data && data.rows.length === 0 && <p className="mt-3 text-xs text-muted">{q ? "Nobody by that name." : "No members yet."}</p>}
      {data && data.rows.length > 0 && (
        <ul className="mt-3">
          {data.rows.map((r) => (
            <li key={r.matrixId} className="flex items-baseline gap-2 border-t border-edge py-1.5 first:border-t-0" data-member={r.matrixId}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-body">{r.name}</span>
                {r.name !== r.matrixId && <span className="block truncate text-2xs text-muted">{r.matrixId}</span>}
              </span>
              {r.mark && <span className={`${chip} text-secondary`} data-mark={r.mark}>{MARK[r.mark]}</span>}
              <span className="shrink-0 text-right text-sm tabular-nums text-body" data-balance>{n(r.balance)}</span>
            </li>
          ))}
        </ul>
      )}
      {data && data.total > data.pageSize && (
        <div className="mt-2 flex items-center gap-2 text-2xs text-muted">
          <span data-range>{n(from)}–{n(to)} of {n(data.total)}</span>
          <button type="button" className={`${btn} ml-auto`} disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <button type="button" className={btn} disabled={to >= data.total} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </section>
  );
}

const PERIODS: { key: StorePeriod; label: string }[] = [{ key: "7d", label: "7 days" }, { key: "30d", label: "30 days" }, { key: "all", label: "All time" }];

function Store() {
  const [period, setPeriod] = useState<StorePeriod>("30d");
  const [items, setItems] = useState<StoreRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    getJson<{ items: StoreRow[] }>(`/api/admin/economy?part=store&period=${period}`, { cache: "no-store" })
      .then((r) => { if (mine === seq.current) { setItems(r.items); setErr(null); } })
      .catch(() => { if (mine === seq.current) setErr("Could not read the store — try again."); });
  }, [period]);
  return (
    <section className={card} aria-label="Store" data-economy-store>
      <h2 className={h2}>Store</h2>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {PERIODS.map((p) => (
          <button key={p.key} type="button" className={pressed(period === p.key)} aria-pressed={period === p.key}
            onClick={() => setPeriod(p.key)} data-period={p.key}>{p.label}</button>
        ))}
      </div>
      {err && <p className="mt-2 text-xs text-secondary">{err}</p>}
      {!items && !err && <p role="status" className="mt-2 text-xs text-muted">Loading the store…</p>}
      {items && items.length === 0 && <p className="mt-3 text-xs text-muted" data-store-empty>Nothing bought</p>}
      {items && items.length > 0 && (
        <ul className="mt-3">
          {items.map((s) => (
            <li key={`${s.sink}:${s.item ?? ""}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-edge py-1.5 first:border-t-0" data-store-item={`${s.sink}:${s.item ?? ""}`}>
              <span className="min-w-0 flex-1 basis-40 truncate text-sm text-body">{s.label}</span>
              <span className="text-2xs tabular-nums text-secondary" data-times>{n(s.times)} {s.times === 1 ? "time" : "times"}</span>
              <span className="text-2xs tabular-nums text-secondary" data-people>{n(s.people)} {s.people === 1 ? "person" : "people"}</span>
              <span className="text-2xs tabular-nums text-body" data-spent>{currencyLabel(s.spent)}</span>
              <span className="w-16 shrink-0 text-right text-2xs text-muted" data-last title={new Date(s.lastAt).toLocaleString()}>{ago(s.lastAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function EconomyPanel() {
  return (
    <>
      <Totals />
      <Balances />
      <Store />
    </>
  );
}
