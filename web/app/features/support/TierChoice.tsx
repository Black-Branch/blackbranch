"use client";

// The Support window's tiers (GET /api/billing/tier): the tiers a card subscription is sold at,
// side by side — name, price, what it gives — with Subscribe for each; a card subscriber gets
// Change tier instead (POST /api/billing/tier). Shown only when an install sells more than one
// tier; with one, the Supporter card stays as it was. Labels only.
import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { formatPrice } from "@/app/lib/moneyFormat";
import { PERK_LABELS, PERKS, type Perk } from "@/app/lib/tierList";
import { Inset } from "@/app/components/chrome";

export type OfferedTier = { id: string; name: string; amount: number; currency: string; perks: Perk[] };
export type CardTier = { tier: string | null; next: { tier: string; at: string } | null } | null;
type Offer = { tiers: OfferedTier[]; card: CardTier };

/** The tiers on sale and the viewer's card tier; `reload` after a change. */
export function useTierOffer(enabled: boolean): Offer & { reload: () => void } {
  const [offer, setOffer] = useState<Offer>({ tiers: [], card: null });
  const reload = useCallback(() => {
    getJson<Offer>("/api/billing/tier", { cache: "no-store" })
      .then((d) => setOffer({ tiers: Array.isArray(d.tiers) ? d.tiers : [], card: d.card ?? null }))
      .catch(() => { /* keep the last answer */ });
  }, []);
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  return { ...offer, reload };
}

const perkLine = (perks: readonly Perk[]) => PERKS.filter((p) => perks.includes(p)).map((p) => PERK_LABELS[p]).join(" · ");
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const rowBtn = "rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-on-accent hover:bg-amber-400 disabled:opacity-50 transition-colors";
const quietBtn = "rounded-lg bg-raised px-3 py-1.5 text-xs font-medium text-heading hover:bg-control disabled:opacity-50 transition-colors";

function Row({ t, children }: { t: OfferedTier; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-edge py-2 first:border-t-0 first:pt-0 last:pb-0" data-tier-offer={t.id}>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-heading">{t.name} · {formatPrice(t.amount, t.currency)}/month</span>
        <span className="block text-xs text-secondary">{perkLine(t.perks)}</span>
      </span>
      {children}
    </li>
  );
}

/** Subscribe per tier. */
export function TierSubscribe({ tiers, busy, onSubscribe }: { tiers: OfferedTier[]; busy: boolean; onSubscribe: (id: string) => void }) {
  return (
    <Inset as="ul">
      {tiers.map((t) => (
        <Row key={t.id} t={t}>
          <button className={rowBtn} disabled={busy} onClick={() => onSubscribe(t.id)}>Subscribe</button>
        </Row>
      ))}
    </Inset>
  );
}

/** Change tier, for a card subscriber. */
export function TierChange({ tiers, card, onChanged, onError }: { tiers: OfferedTier[]; card: CardTier; onChanged: () => void; onError: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const current = card?.tier ?? null;
  const nextName = card?.next ? tiers.find((t) => t.id === card.next!.tier)?.name ?? null : null;

  const change = async (id: string) => {
    setBusy(true);
    setDone(null);
    try {
      const res = await postJson("/api/billing/tier", { tier: id });
      const r = (await res.json().catch(() => null)) as { kind?: string; applied?: boolean; payUrl?: string | null; at?: string; error?: string } | null;
      if (!res.ok) {
        onError(r?.error === "change_pending" ? "Waiting for payment" : r?.error === "trialing" ? "After the trial" : r?.error === "renewal_off" ? "Renewal is off" : "Not changed");
        return;
      }
      if (r?.kind === "up" && !r.applied) {
        setDone("Waiting for payment");
        if (r.payUrl) window.open(r.payUrl, "_blank", "noopener");
      } else if (r?.kind === "down" && r.at) setDone(`From ${day(r.at)}`);
      else setDone("Done");
      setOpen(false);
      onChanged();
    } catch {
      onError("No answer");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 flex flex-col gap-2">
      {card?.next && nextName && <p className="text-xs text-secondary">{nextName} from {day(card.next.at)}</p>}
      {done && <p role="status" className="text-xs text-secondary">{done}</p>}
      {open ? (
        <Inset as="ul">
          {tiers.map((t) => (
            <Row key={t.id} t={t}>
              {t.id === current && !card?.next
                ? <span className="text-xs text-muted">Current</span>
                : <button className={quietBtn} disabled={busy} onClick={() => void change(t.id)}>{t.id === current ? "Keep" : "Switch"}</button>}
            </Row>
          ))}
        </Inset>
      ) : (
        <button className={quietBtn} onClick={() => setOpen(true)}>Change tier</button>
      )}
    </div>
  );
}
