"use client";

// Admin Panel → Site → Points: the site currency as settings.
// Name and look, Buying and Earning are instance keys (KeyCards, the same rows as every other
// section); Store prices is a table of its own, edited as prices. A price is stored as streams of
// earning (so a later change to what a stream earns moves it with the rest); the table converts.
// What a typical viewer earns per stream is shown as information, never edited here.
//
// Every route behind this checks is_admin itself — this component being admin-only is not the
// guard. Prices are public; nothing secret passes through here.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { FIELD } from "@/app/components/SettingsControls";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { currencyLabel, currencyName } from "@/app/lib/currency";
import { formatCoinsShort } from "@/app/lib/coins";
import PointsIcon from "@/app/components/PointsIcon";
import { SettingRow, CardSave, CardTitle } from "@/app/components/SettingRows";
import { card, h2 } from "./parts";
import { keyGroupsFor } from "./adminLayout";
import KeyCards from "./KeyCards";

type PriceRow = { itemKey: string; baseStreams: number; price: number };

/** Plain names for the store's items (the keys are the spend sinks' own). */
const ITEM_LABEL: Record<string, string> = {
  sticker: "Sticker", sticker_boost: "Sticker boost (least)", highlight: "Highlight a message",
  tts: "Read a message aloud", badge_slot: "Extra badge slot",
};
const narrow = `${FIELD} w-20 shrink-0 px-2 text-xs tabular-nums`;

/** The streams of earning a typed price is stored as (three decimals, as the column holds).
 *  @test-only exported so pointsPanel.render.test.ts can hold the conversion (the row calls it here). */
export function streamsForPrice(price: number, e: number): number {
  return Math.round((price / e) * 1000) / 1000;
}

/** One item on one line (the row rules): its name, its price box, and what that is in streams. */
function PriceRowEdit({ row, draft, setDraft }: { row: PriceRow; draft: string; setDraft: (v: string) => void }) {
  const label = ITEM_LABEL[row.itemKey] ?? row.itemKey;
  return (
    <li className="border-t border-edge py-1.5 first:border-t-0" data-item={row.itemKey}>
      <SettingRow layout="line" name={label} control={
        <>
          <input className={narrow} inputMode="numeric" value={draft} onChange={(ev) => setDraft(ev.target.value.replace(/\D/g, ""))}
            aria-label={`${label}: price`} />
          <span className="text-2xs text-muted">{currencyName()}</span>
          <span className="text-2xs tabular-nums text-muted" data-streams>about {row.baseStreams} stream{row.baseStreams === 1 ? "" : "s"} of earning</span>
        </>
      } />
    </li>
  );
}

function StorePrices({ note }: { note: (m: string) => void }) {
  const [data, setData] = useState<{ rows: PriceRow[]; e: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    getJson<{ rows: PriceRow[]; e: number }>("/api/admin/points", { cache: "no-store" })
      .then((d) => { setData(d); setDrafts({}); setErr(null); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "could not load"));
  }, []);
  useEffect(() => { load(); }, [load]);

  const draftOf = (r: PriceRow) => drafts[r.itemKey] ?? String(r.price);
  const changed = (data?.rows ?? []).filter((r) => { const d = draftOf(r); return d.trim() !== "" && Number(d) > 0 && Number(d) !== r.price; });

  // The card's one Save (rule 3): every price that changed, one call each.
  async function save() {
    if (!data || !changed.length) return;
    setBusy(true);
    try {
      for (const r of changed) {
        const label = ITEM_LABEL[r.itemKey] ?? r.itemKey;
        try {
          const res = await postJson(`/api/admin/points/prices/${encodeURIComponent(r.itemKey)}`, { baseStreams: streamsForPrice(Number(draftOf(r)), data.e) }, "PUT");
          const j = (await res.json().catch(() => ({}))) as { error?: string; from?: number; to?: number };
          note(res.ok ? `${label}: ${j.from} → ${j.to}.` : `${label}: ${j.error ?? "not saved"}`);
        } catch { note(`${label}: not saved (network)`); }
      }
    } finally { setBusy(false); load(); }
  }

  return (
    <section className={card} aria-label="Store prices">
      <CardTitle title="Store prices" />
      {err && <p className="mt-2 text-xs text-red-300">Could not load the prices: {err}</p>}
      {!data && !err && <p role="status" className="mt-2 text-xs text-muted">Loading prices…</p>}
      {data && (
        <form className="mt-1" onSubmit={(ev) => { ev.preventDefault(); void save(); }}>
          <p className="text-xs text-secondary" data-typical>A typical viewer earns about {currencyLabel(data.e)} per stream.</p>
          <ul className="mt-2">
            {data.rows.map((r) => <PriceRowEdit key={r.itemKey} row={r} draft={draftOf(r)} setDraft={(v) => setDrafts((d) => ({ ...d, [r.itemKey]: v }))} />)}
          </ul>
          <CardSave changes={changed.length} busy={busy} what="Store prices" />
        </form>
      )}
    </section>
  );
}

export default function PointsPanel({ inst, reloadInst, note }: {
  inst: InstanceView; reloadInst: () => void; note: (m: string) => void;
}) {
  return (
    <>
      <section className={card} aria-label="How points look">
        <h2 className={h2}>How it reads</h2>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-body">
          <span className="inline-flex items-center gap-1"><PointsIcon size={16} /> {currencyLabel(150)}</span>
          <span className="tabular-nums">{formatCoinsShort(1475)}</span>
          <span className="text-secondary">“Not enough {currencyName()}.”</span>
        </p>
      </section>
      <KeyCards view={inst} groups={keyGroupsFor("site", "points")} onChanged={reloadInst} note={note} />
      <StorePrices note={note} />
    </>
  );
}
