"use client";

// Admin Panel › Payments › Tiers: the install's subscription tiers (`billing.tiers`), lowest first,
// and under them the Counts as table — what each outside level is worth and which tier it counts
// as. Labels only (task 101). The list is saved through the settings route, whose guard refuses
// deleting a tier somebody holds and changing a held tier's price (tierGuard.ts); the Patreon map
// (`patreon.tierMap`) and the outside levels (`money.countsAs`) are saved the same way.
import { useCallback, useEffect, useState } from "react";
import { postJson, postJsonOrThrow } from "@/app/lib/http";
import { lowestLevel } from "@/app/lib/countsAsLevels";
import type { PatreonTier } from "@/app/lib/patreonApi";
import { PERKS, PERK_LABELS, SUPPORTER_ID, lessThanBelow, mintTierId, type TierDef } from "@/app/lib/tierList";
import { StateLabel } from "@/app/components/SettingRows";
import { Card } from "@/app/components/chrome";
import { btn, input } from "./parts";

type View = {
  tiers: TierDef[];
  supporterPriceId: string | null;
  holders: Record<string, number> | null;
  badges: { id: number; name: string }[];
  countsAs: { value: unknown } | null;
  /** A Twitch level counts and the streamer's Twitch link does not allow reading who is subscribed. */
  twitchReconnect: { canReconnect: boolean } | null;
  /** Kick counts and does not send this site its subscription events. */
  kickEventsMissing: boolean;
};
type PatreonView = { configured: boolean; tiers: PatreonTier[]; map: Record<string, string>; error?: string };
type Level = { usd: number; tier: string | null };
type Platform = { share: number; levels: Record<string, Level> };
type CountsAs = { twitch: Platform; kick: Platform; youtube: Platform; patreon: { share: number } };

const DEFAULTS: CountsAs = {
  twitch: { share: 0.5, levels: { tier1: { usd: 4.99, tier: null }, tier2: { usd: 9.99, tier: null }, tier3: { usd: 24.99, tier: null }, prime: { usd: 4.99, tier: null } } },
  kick: { share: 0.95, levels: { sub: { usd: 4.99, tier: null } } },
  youtube: { share: 0.7, levels: {} },
  patreon: { share: 0.85 },
};
const LEVEL_NAMES: Record<string, string> = { tier1: "Tier 1", tier2: "Tier 2", tier3: "Tier 3", prime: "Prime", sub: "Sub" };

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);
function platformOf(v: unknown, d: Platform, fixed: boolean): Platform {
  const o = v && typeof v === "object" ? (v as { share?: unknown; levels?: unknown }) : {};
  const given = o.levels && typeof o.levels === "object" ? (o.levels as Record<string, { usd?: unknown; tier?: unknown }>) : {};
  const names = fixed ? Object.keys(d.levels) : Object.keys(given);
  const levels: Record<string, Level> = {};
  for (const n of names) {
    const g = given[n] ?? {};
    levels[n] = { usd: num(g.usd, d.levels[n]?.usd ?? 4.99), tier: typeof g.tier === "string" ? g.tier : null };
  }
  return { share: num(o.share, d.share), levels };
}
function countsAsOf(v: unknown): CountsAs {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const p = o.patreon && typeof o.patreon === "object" ? (o.patreon as { share?: unknown }) : {};
  return {
    twitch: platformOf(o.twitch, DEFAULTS.twitch, true),
    kick: platformOf(o.kick, DEFAULTS.kick, true),
    youtube: platformOf(o.youtube, DEFAULTS.youtube, false),
    patreon: { share: num(p.share, DEFAULTS.patreon.share) },
  };
}

const settingUrl = (key: string) => `/api/admin/instance/${encodeURIComponent(key)}`;
async function saveSetting(key: string, value: string | null): Promise<string | null> {
  try {
    const res = value === null ? await postJson(settingUrl(key), undefined, "DELETE") : await postJson(settingUrl(key), { value }, "PUT");
    if (res.ok) return null;
    const b = (await res.json().catch(() => ({}))) as { error?: string };
    return b.error ?? `the site answered ${res.status}`;
  } catch { return "the site did not answer"; }
}

const small = "h-6 rounded-md border border-edge bg-surface-2 px-1.5 text-xs text-body";

function TierSelect({ id, value, tiers, onChange, label }: { id: string; value: string | null; tiers: TierDef[]; onChange: (v: string | null) => void; label: string }) {
  return (
    <select id={id} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} className={small} aria-label={label}>
      <option value="">Nothing</option>
      {tiers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
    </select>
  );
}

export default function TiersPanel({ note }: { note: (m: string) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState<TierDef[]>([]);
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [patreon, setPatreon] = useState<PatreonView | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<CountsAs>(DEFAULTS);
  const [busy, setBusy] = useState(false);
  const [newLevel, setNewLevel] = useState("");

  const load = useCallback(() => {
    fetch("/api/admin/tiers", { cache: "no-store" }).then(async (r) => (await r.json()) as View)
      .then((v) => { setView(v); setDraft(v.tiers); setCounts(countsAsOf(v.countsAs?.value)); })
      .catch(() => note("Tiers unreachable"));
    fetch("/api/admin/patreon/tiers", { cache: "no-store" }).then(async (r) => (await r.json()) as PatreonView)
      .then((p) => { setPatreon(p); setMap(p.map ?? {}); })
      .catch(() => setPatreon({ configured: true, tiers: [], map: {}, error: "Patreon unreachable" }));
  }, [note]);
  useEffect(() => { load(); }, [load]);
  if (!view) return null;

  const set = (i: number, patch: Partial<TierDef>) => setDraft((d) => d.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const move = (i: number, by: number) => setDraft((d) => {
    const j = i + by;
    if (j < 0 || j >= d.length) return d;
    const next = [...d];
    [next[i], next[j]] = [next[j]!, next[i]!];
    return next;
  });
  const add = () => setDraft((d) => [...d, {
    id: mintTierId(d.map((t) => t.id)), name: "New tier", priceId: null, badgeId: null,
    // Pre-ticks the perks of the tier below it.
    perks: [...(d[d.length - 1]?.perks ?? PERKS)], hidden: false,
  }]);
  const remove = (i: number) => setDraft((d) => d.filter((_, j) => j !== i));
  const check = async (t: TierDef) => {
    const priceId = t.priceId ?? (t.id === SUPPORTER_ID ? view.supporterPriceId : null);
    try {
      const res = await postJson("/api/admin/tiers", { priceId });
      const r = (await res.json()) as { ok?: boolean; detail?: string };
      setChecks((c) => ({ ...c, [t.id]: `${r.ok ? "✓" : "✗"} ${r.detail ?? ""}` }));
    } catch { setChecks((c) => ({ ...c, [t.id]: "✗ no answer" })); }
  };
  const tiersChanged = JSON.stringify(draft) !== JSON.stringify(view.tiers);
  const saveTiers = async () => {
    setBusy(true);
    const e = await saveSetting("billing.tiers", JSON.stringify(draft));
    note(e ? `Not saved: ${e}.` : "Saved.");
    setBusy(false);
    load();
  };
  const weaker = lessThanBelow(draft);
  const nameOf = (id: string) => draft.find((t) => t.id === id)?.name ?? id;

  // The Counts as table.
  const mapChanged = JSON.stringify(map) !== JSON.stringify(patreon?.map ?? {});
  const countsChanged = view.countsAs !== null && JSON.stringify(counts) !== JSON.stringify(countsAsOf(view.countsAs.value));
  const saveCounts = async () => {
    setBusy(true);
    let e: string | null = null;
    if (mapChanged) e = await saveSetting("patreon.tierMap", Object.keys(map).length ? JSON.stringify(map) : null);
    if (!e && countsChanged) e = await saveSetting("money.countsAs", JSON.stringify(counts));
    note(e ? `Not saved: ${e}.` : "Saved.");
    setBusy(false);
    load();
  };
  const setLevel = (p: "twitch" | "kick" | "youtube", name: string, patch: Partial<Level>) =>
    setCounts((c) => ({ ...c, [p]: { ...c[p], levels: { ...c[p].levels, [name]: { ...c[p].levels[name]!, ...patch } } } }));
  const setShare = (p: keyof CountsAs, pct: number) => setCounts((c) => ({ ...c, [p]: { ...c[p], share: Math.min(1, Math.max(0, pct / 100)) } }));
  const noCounts = view.countsAs === null;
  const savedTiers = view.tiers;

  const shareBox = (p: keyof CountsAs, label: string) => (
    <input type="number" min={0} max={100} step={1} value={Math.round(counts[p].share * 100)} disabled={noCounts}
      onChange={(e) => setShare(p, Number(e.target.value))} className={`${small} w-16`} aria-label={`${label} share`} />
  );
  const priceBox = (p: "twitch" | "kick" | "youtube", name: string, label: string) => (
    <input type="number" min={0} step={0.01} value={counts[p].levels[name]!.usd} disabled={noCounts}
      onChange={(e) => setLevel(p, name, { usd: Number(e.target.value) })} className={`${small} w-20`} aria-label={`${label} price`} />
  );
  // A level its platform does not tell apart counts as another one: Twitch reports Prime as Tier 1,
  // and YouTube's member badge names no level, so every member counts as the lowest-priced one.
  const lowest = lowestLevel(counts.youtube.levels);
  const sameAs = (p: "twitch" | "kick" | "youtube", name: string): string | null =>
    p === "twitch" && name === "prime" ? LEVEL_NAMES.tier1! : p === "youtube" && name !== lowest ? lowest : null;
  // The connect flow the Stream info card uses; it comes back to the site.
  const reconnectTwitch = async () => {
    try {
      const { authorizationUrl } = await postJsonOrThrow<{ authorizationUrl: string }>("/api/auth/link/twitch/initiate");
      window.location.assign(authorizationUrl);
    } catch { note("Couldn't reconnect Twitch."); }
  };
  const levelRow = (p: "twitch" | "kick" | "youtube", name: string, label: string, removable = false) => (
    <tr key={`${p}-${name}`} className="border-t border-edge">
      <td className="py-1.5 pr-2 text-xs text-body">{label}</td>
      <td className="py-1.5 pr-2">{priceBox(p, name, label)}</td>
      <td className="py-1.5 pr-2">{shareBox(p, label)}</td>
      <td className="py-1.5">
        <span className="flex flex-wrap items-center gap-2">
          {sameAs(p, name) ? <StateLabel>As {sameAs(p, name)}</StateLabel> : (
            <TierSelect id={`counts-${p}-${name}`} value={counts[p].levels[name]!.tier} tiers={savedTiers} label={`${label} counts as`}
              onChange={(v) => setLevel(p, name, { tier: v })} />
          )}
          {p === "twitch" && name === "tier1" && view.twitchReconnect && (view.twitchReconnect.canReconnect
            ? <button className={btn} onClick={() => void reconnectTwitch()}>Reconnect Twitch</button>
            : <StateLabel tone="warn">Reconnect Twitch</StateLabel>)}
          {p === "kick" && view.kickEventsMissing && <StateLabel tone="warn">No webhook</StateLabel>}
          {removable && (
            <button className={btn} disabled={noCounts} onClick={() => setCounts((c) => {
              const levels = { ...c.youtube.levels };
              delete levels[name];
              return { ...c, youtube: { ...c.youtube, levels } };
            })}>Remove</button>
          )}
        </span>
      </td>
    </tr>
  );

  return (
    <>
      <Card title="Tiers">
        <ol>
          {draft.map((t, i) => {
            const held = view.holders?.[t.id] ?? 0;
            const below = weaker.filter((w) => w.higher === t.id);
            return (
              <li key={t.id} className="border-t border-edge py-2 first:border-t-0" data-tier={t.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <input value={t.name} maxLength={40} onChange={(e) => set(i, { name: e.target.value })} className={input} aria-label="Name" />
                  <input value={t.priceId ?? ""} placeholder={t.id === SUPPORTER_ID ? view.supporterPriceId ?? "price_…" : "price_…"} spellCheck={false}
                    onChange={(e) => set(i, { priceId: e.target.value.trim() || null })} className={input} aria-label={`${t.name} Stripe price`} />
                  <button className={btn} onClick={() => void check(t)}>Check</button>
                  {checks[t.id] && <span className="text-2xs text-secondary">{checks[t.id]}</span>}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-3">
                  <select value={t.badgeId ?? ""} onChange={(e) => set(i, { badgeId: e.target.value ? Number(e.target.value) : null })} className={small} aria-label={`${t.name} badge`}>
                    <option value="">Subscriber badge</option>
                    {view.badges.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                  {PERKS.map((p) => (
                    <label key={p} className="flex items-center gap-1 text-xs text-body">
                      <input type="checkbox" checked={t.perks.includes(p)}
                        onChange={(e) => set(i, { perks: e.target.checked ? PERKS.filter((x) => x === p || t.perks.includes(x)) : t.perks.filter((x) => x !== p) })} />
                      {PERK_LABELS[p]}
                    </label>
                  ))}
                  <label className="flex items-center gap-1 text-xs text-body">
                    <input type="checkbox" checked={t.hidden} onChange={(e) => set(i, { hidden: e.target.checked })} />
                    Hidden
                  </label>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <button className={btn} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${t.name} down a rank`}>Lower</button>
                  <button className={btn} disabled={i === draft.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${t.name} up a rank`}>Higher</button>
                  <button className={btn} disabled={t.id === SUPPORTER_ID || held > 0} onClick={() => remove(i)}>Delete</button>
                  {held > 0 && <StateLabel>{held === 1 ? "1 holder" : `${held} holders`}</StateLabel>}
                  {below.map((w) => (
                    <StateLabel key={w.lower} tone="warn">Less than {nameOf(w.lower)}: {w.perks.map((p) => PERK_LABELS[p]).join(", ")}</StateLabel>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
        <div className="mt-3 flex justify-between border-t border-edge pt-2">
          <button className={btn} onClick={add}>Add tier</button>
          <button className={btn} disabled={busy || !tiersChanged} onClick={saveTiers}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </Card>

      <Card title="Counts as">
        <table className="w-full">
          <thead>
            <tr className="text-left text-2xs text-muted">
              <th className="pb-1 pr-2 font-medium"> </th>
              <th className="pb-1 pr-2 font-medium">Its price</th>
              <th className="pb-1 pr-2 font-medium">Your share %</th>
              <th className="pb-1 font-medium">Counts as</th>
            </tr>
          </thead>
          <tbody>
            {!patreon ? null : !patreon.configured ? (
              <tr className="border-t border-edge"><td className="py-1.5 text-xs text-body">Patreon</td><td colSpan={3}><StateLabel>No Patreon client yet</StateLabel></td></tr>
            ) : patreon.error ? (
              <tr className="border-t border-edge"><td className="py-1.5 text-xs text-body">Patreon</td><td colSpan={3}><StateLabel tone="warn">{patreon.error}</StateLabel></td></tr>
            ) : patreon.tiers.map((p) => (
              <tr key={`patreon-${p.id}`} className="border-t border-edge">
                <td className="py-1.5 pr-2 text-xs text-body">
                  Patreon · {p.title || `Tier ${p.id}`}{!p.published && <span className="text-muted"> · not published</span>}
                </td>
                <td className="py-1.5 pr-2 text-xs text-body">{p.amountCents != null ? (p.amountCents / 100).toFixed(2) : ""}</td>
                <td className="py-1.5 pr-2">{shareBox("patreon", "Patreon")}</td>
                <td className="py-1.5">
                  <TierSelect id={`patreon-tier-${p.id}`} value={map[p.id] ?? null} tiers={savedTiers} label={`What ${p.title || `tier ${p.id}`} counts as`}
                    onChange={(v) => setMap((m) => { const next = { ...m }; if (v) next[p.id] = v; else delete next[p.id]; return next; })} />
                </td>
              </tr>
            ))}
            {Object.keys(counts.twitch.levels).map((n) => levelRow("twitch", n, `Twitch · ${LEVEL_NAMES[n] ?? n}`))}
            {Object.keys(counts.kick.levels).map((n) => levelRow("kick", n, `Kick · ${LEVEL_NAMES[n] ?? n}`))}
            {Object.keys(counts.youtube.levels).map((n) => levelRow("youtube", n, `YouTube · ${n}`, true))}
          </tbody>
        </table>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-edge pt-2">
          <span className="flex items-center gap-2">
            <input value={newLevel} maxLength={60} onChange={(e) => setNewLevel(e.target.value)} disabled={noCounts}
              className={`${small} w-40`} aria-label="YouTube level name" placeholder="YouTube level" />
            <button className={btn} disabled={noCounts || !newLevel.trim() || newLevel.trim() in counts.youtube.levels}
              onClick={() => { const n = newLevel.trim(); setCounts((c) => ({ ...c, youtube: { ...c.youtube, levels: { ...c.youtube.levels, [n]: { usd: 4.99, tier: null } } } })); setNewLevel(""); }}>
              Add level
            </button>
          </span>
          <button className={btn} disabled={busy || (!mapChanged && !countsChanged)} onClick={saveCounts}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </Card>
    </>
  );
}
