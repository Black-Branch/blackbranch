"use client";

// Admin Panel → Payments → Connections, the Patreon perks card (task 71): each tier of the creator's
// Patreon campaign, as Patreon lists it, and what it gives a linked patron here — Supporter, or
// nothing (the default). Saving writes `patreon.tierMap` through the settings route; the site then
// re-reads every linked patron's membership (subscriptions/patreon.ts). Linking and the credit of
// patrons' payments work whatever is picked; only perks depend on this.
import { useCallback, useEffect, useState } from "react";
import { postJson } from "@/app/lib/http";
import type { PatreonTier } from "@/app/lib/patreonApi";
import { CardTitle, SettingRow, StateLabel } from "@/app/components/SettingRows";
import { card, btn } from "./parts";

type View = { configured: boolean; tiers: PatreonTier[]; map: Record<string, string>; failed?: number; error?: string };

export default function PatreonPerksPanel({ note }: { note: (m: string) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetch("/api/admin/patreon/tiers", { cache: "no-store" })
      .then(async (r) => (await r.json()) as View)
      .then((v) => { setView(v); setDraft(v.map ?? {}); })
      .catch(() => setView({ configured: true, tiers: [], map: {}, error: "Could not load the Patreon tiers." }));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!view) return null;
  const save = async () => {
    setBusy(true);
    try {
      const key = `/api/admin/instance/${encodeURIComponent("patreon.tierMap")}`;
      // Nothing picked anywhere = the setting cleared (no perks), not an empty map stored.
      const res = Object.keys(draft).length ? await postJson(key, { value: JSON.stringify(draft) }, "PUT") : await postJson(key, undefined, "DELETE");
      const b = (await res.json().catch(() => ({}))) as { error?: string };
      note(res.ok ? "Saved." : `Not saved: ${b.error ?? `the site answered ${res.status}`}.`);
    } catch { note("Not saved: the site did not answer."); }
    finally { setBusy(false); load(); }
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(view.map ?? {});

  return (
    <section className={card}>
      <CardTitle title="Patreon perks" />
      {/* The one money rule a tier's choice rests on (task 101 review B); the rest is the wiki's. */}
      <p className="mt-1 text-xs text-secondary" data-perks-rule>Perks last only while Patreon says the period is paid.</p>
      {(view.failed ?? 0) > 0 && (
        <p role="status" className="mt-2 text-xs text-amber-300" data-perks-failed>
          {view.failed === 1 ? "1 Patreon update" : `${view.failed} Patreon updates`} not applied in 30 days
        </p>
      )}
      {!view.configured ? (
        // The tiers need the Patreon client (the card below): a state, not an instruction (task 103).
        <p className="mt-3"><StateLabel>No Patreon client yet</StateLabel></p>
      ) : view.error ? (
        <p role="status" className="mt-3 text-xs text-amber-300">{view.error}</p>
      ) : view.tiers.length === 0 ? (
        <p className="mt-3 text-xs text-muted">No tiers</p>
      ) : (
        <div className="mt-2">
          <ul>
          {view.tiers.map((t) => (
            <li key={t.id} className="border-t border-edge py-1.5 first:border-t-0">
            {/* One line per tier (the row rules): its name, then what it gives. */}
            <SettingRow layout="line" labelFor={`patreon-tier-${t.id}`} name={
              <>
                {t.title || `Tier ${t.id}`}
                {t.amountCents != null && <span className="text-muted"> · {(t.amountCents / 100).toFixed(2)}</span>}
                {!t.published && <span className="text-muted"> · not published</span>}
              </>
            } control={
              <select id={`patreon-tier-${t.id}`}
                value={draft[t.id] ?? ""}
                onChange={(e) => setDraft((d) => {
                  const next = { ...d };
                  if (e.target.value) next[t.id] = e.target.value; else delete next[t.id];
                  return next;
                })}
                className="h-6 rounded-md border border-edge bg-surface-2 px-1.5 text-xs text-body"
                aria-label={`What ${t.title || `tier ${t.id}`} gives here`}
              >
                <option value="">Nothing</option>
                <option value="supporter">Supporter</option>
              </select>
            } />
            </li>
          ))}
          </ul>
          <div className="mt-3 flex justify-end border-t border-edge pt-2">
            <button className={btn} disabled={busy || !changed} onClick={save}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </div>
      )}
    </section>
  );
}
