"use client";
// The Stream tab's Stream info card (ROADMAP 28, #248 + #132): write the stream's info once and send
// it to every connected platform. Closed until opened — opening reads each platform (YouTube's read
// costs 1–2 units of the allowance chat copies use; 3–4 when there is no stream to edit, to find
// the stream key a new one would go on), and only Refresh reads again; nothing polls.
// "Check changes" shows, per platform, what would change (old → new) with a tick each; nothing is
// written until Send. Each platform's result comes back on its own, in its own words.
import { useEffect, useState } from "react";
import { getJson, postJsonOrThrow } from "@/app/lib/http";
import PlatformIcon from "@/app/components/PlatformIcon";
import { Fold } from "@/app/components/chrome";
import {
  parseTags, youtubeCost, youtubeCostWords,
  type InfoField, type InfoRead, type PlatformPlan, type StreamInfoForm,
} from "@/app/lib/streamInfo";
import type { SendResult } from "@/app/lib/streamInfoPlatforms";
import { StateLabel } from "@/app/components/SettingRows";
import { AdminJump } from "./AdminJump";
import { card, cardTitle } from "./StreamCharts";

type View = { reads: InfoRead[]; youtubeUnits: number; streamerSet: boolean; youtubeSpentUntil: number | null; canReconnect: boolean };
type PlanReply = { plans: PlatformPlan[]; results: SendResult[] | null; youtubeSpentUntil: number | null };
type Draft = { title: string; category: string; tags: string; description: string; start: string };

const FIELD: Record<InfoField, string> = { title: "Title", category: "Category", tags: "Tags", description: "Description", thumbnail: "Thumbnail", scheduledStart: "Start" };
const input = "h-7 w-full min-w-0 rounded-md border border-edge bg-surface-2 px-2 text-xs text-body";
const button = "inline-flex h-7 items-center rounded-md border border-edge bg-surface-2 px-2.5 text-xs text-body hover:bg-surface-3 disabled:opacity-50";
const OUTCOME: Record<SendResult["outcome"], { word: string; tone: string }> = {
  sent: { word: "Sent", tone: "text-emerald-300" },
  partly: { word: "Partly sent", tone: "text-amber-300" },
  refused: { word: "Refused", tone: "text-red-400" },
  failed: { word: "Not sent", tone: "text-red-400" },
  reconnect: { word: "Not sent", tone: "text-amber-300" },
};

const when = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : iso;
};
const showValue = (field: InfoField, v: string) => (field === "scheduledStart" && v !== "none" ? when(v) : v);

/** The form as the platforms have it now: the first title any of them shows, and so on. */
function prefill(reads: readonly InfoRead[]): Draft {
  const d: Draft = { title: "", category: "", tags: "", description: "", start: "" };
  for (const r of reads) {
    if (r.status !== "ready") continue;
    const n = r.now;
    if (n.platform === "twitch" || n.platform === "kick") {
      d.title ||= n.title;
      d.category ||= n.categoryName;
      if (!d.tags && n.tags?.length) d.tags = n.tags.join(", ");
    } else if (n.platform === "youtube" && n.broadcast) {
      d.title ||= n.broadcast.title;
      d.description ||= n.broadcast.description;
    } else if (n.platform === "streamplace" && n.record && typeof n.record.value.title === "string") {
      d.title ||= n.record.value.title;
    }
  }
  return d;
}

const formOf = (d: Draft): StreamInfoForm => ({
  title: d.title, category: d.category, tags: parseTags(d.tags), description: d.description,
  scheduledStart: d.start ? new Date(d.start).toISOString() : null,
});

/** `onTitle`: told the title in the form as it changes ("" while the card is closed). */
export function StreamInfoCard({ onTitle }: { onTitle?: (title: string) => void } = {}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [thumb, setThumb] = useState<File | null>(null);
  const [plans, setPlans] = useState<{ list: PlatformPlan[]; at: number; spentUntil: number | null } | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [results, setResults] = useState<SendResult[] | null>(null);
  const [busy, setBusy] = useState<"read" | "check" | "send" | null>(null);
  // After a send the reads are what the platforms HAD: Refresh reads them again (a read costs YouTube units).
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formTitle = draft?.title ?? "";
  useEffect(() => { onTitle?.(formTitle); }, [formTitle, onTitle]);

  function load(refresh: boolean) {
    setBusy("read");
    setLoadFailed(false);
    getJson<View>(`/api/admin/stream/info${refresh ? "?refresh=1" : ""}`)
      .then((v) => { setView(v); setDraft((d) => d ?? prefill(v.reads)); setPlans(null); setStale(false); })
      .catch(() => setLoadFailed(true))
      .finally(() => setBusy(null));
  }
  function openCard(next: boolean) { setOpen(next); if (next && !view && busy === null) load(false); }

  const edit = (patch: Partial<Draft>) => { setDraft((d) => ({ ...(d ?? prefill([])), ...patch })); setPlans(null); setResults(null); };

  async function post(send: string[] | null): Promise<PlanReply> {
    const body = new FormData();
    body.set("form", JSON.stringify(formOf(draft!)));
    if (send) body.set("send", JSON.stringify(send));
    if (thumb) body.set("thumbnail", thumb);
    const res = await fetch("/api/admin/stream/info", { method: "POST", body });
    const reply = (await res.json().catch(() => null)) as (PlanReply & { error?: string }) | null;
    if (!res.ok || !reply) throw new Error(reply?.error ?? `The site answered ${res.status}.`);
    return reply;
  }
  async function check() {
    setBusy("check"); setError(null); setResults(null);
    try {
      const r = await post(null);
      setPlans({ list: r.plans, at: Date.now(), spentUntil: r.youtubeSpentUntil });
      setTicked(r.plans.filter((p) => p.request).map((p) => p.key));
    } catch (e) { setError(e instanceof Error && e.message ? e.message : "Couldn't check the changes."); }
    finally { setBusy(null); }
  }
  async function send() {
    setBusy("send"); setError(null);
    try {
      const r = await post(ticked);
      setResults(r.results ?? []);
      setPlans(null);
      setStale(true);
    } catch (e) { setError(e instanceof Error && e.message ? e.message : "Couldn't send."); }
    finally { setBusy(null); }
  }
  async function reconnect(platform: string) {
    try {
      const { authorizationUrl } = await postJsonOrThrow<{ authorizationUrl: string }>(`/api/auth/link/${platform}/initiate`);
      window.location.assign(authorizationUrl);
    } catch { setError(`Couldn't start reconnecting ${platform}.`); }
  }

  const hasYoutube = !!view?.reads.some((r) => r.key === "youtube");
  const sendable = plans?.list.filter((p) => p.request && ticked.includes(p.key)) ?? [];

  return (
    <section className={card} data-section="stream-info">
      <div className={cardTitle}>
        <span>Stream info</span>
        {open && (
          <button type="button" onClick={() => load(true)} disabled={busy !== null} className="normal-case tracking-normal font-normal text-2xs text-muted underline hover:text-strong">Refresh</button>
        )}
      </div>
      <div className="mt-1">
      <Fold open={open} onOpenChange={openCard} lazy size="xs"
        summary="Title, category and tags">
      {!view && <p className="mt-2 text-xs text-muted">{loadFailed ? "Couldn't read the platforms." : "Reading the platforms…"}</p>}
      {view && !view.streamerSet && (
        <p className="mt-2 text-xs text-muted" data-no-streamer>
          No streamer account set ·{" "}
          <AdminJump place="site/general">Set it (Admin → Site → Streamer)</AdminJump>
        </p>
      )}
      {view?.streamerSet && view.reads.length === 0 && (
        <p className="mt-2 text-xs text-muted">No platform is set up. <AdminJump place="platforms">Admin → Platforms</AdminJump></p>
      )}
      {view && view.reads.length > 0 && draft && (
        <div className="mt-2 flex flex-col gap-2">
          <label className="flex flex-col gap-0.5 text-2xs text-muted">Title
            <input className={input} value={draft.title} onChange={(e) => edit({ title: e.target.value })} data-field="title" />
          </label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-0.5 text-2xs text-muted">Category
              <input className={input} value={draft.category} onChange={(e) => edit({ category: e.target.value })} data-field="category" />
            </label>
            <label className="flex flex-col gap-0.5 text-2xs text-muted">Tags
              <input className={input} value={draft.tags} onChange={(e) => edit({ tags: e.target.value })} data-field="tags" />
            </label>
          </div>
          {hasYoutube && (
            <fieldset className="flex flex-col gap-2 rounded-md border border-edge px-2 pb-2 pt-1" data-youtube-fields>
              <legend className="px-1 text-2xs text-muted">YouTube only</legend>
              <label className="flex flex-col gap-0.5 text-2xs text-muted">Description
                <textarea className={`${input} h-16 py-1`} value={draft.description} onChange={(e) => edit({ description: e.target.value })} data-field="description" />
              </label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-0.5 text-2xs text-muted">Start time
                  <input type="datetime-local" className={input} value={draft.start} onChange={(e) => edit({ start: e.target.value })} data-field="start" />
                </label>
                <label className="flex flex-col gap-0.5 text-2xs text-muted">Thumbnail
                  <input type="file" accept="image/png,image/jpeg" className="text-2xs text-body" data-field="thumbnail"
                    onChange={(e) => { setThumb(e.target.files?.[0] ?? null); setPlans(null); setResults(null); }} />
                </label>
              </div>
            </fieldset>
          )}

          {!plans && stale && <div data-stale><StateLabel tone="warn">From before the send</StateLabel></div>}
          {!plans && (
            <ul className="divide-y divide-edge" data-reads>
              {view.reads.map((r) => <ReadRow key={r.key} r={r} canReconnect={view.canReconnect} onReconnect={reconnect} />)}
            </ul>
          )}
          {!plans && (
            <div><button type="button" className={button} onClick={() => void check()} disabled={busy !== null} data-check>{busy === "check" ? "Checking…" : "Check changes"}</button></div>
          )}

          {plans && (
            <>
              <ul className="divide-y divide-edge" data-plans>
                {plans.list.map((p) => (
                  <PlanRow key={p.key} p={p} on={ticked.includes(p.key)} canReconnect={view.canReconnect} onReconnect={reconnect}
                    onTick={(on) => setTicked((t) => (on ? [...t, p.key] : t.filter((k) => k !== p.key)))} />
                ))}
              </ul>
              {hasYoutube && <p className="text-2xs text-muted" data-cost>{youtubeCostWords(youtubeCost(plans.list, ticked), plans.spentUntil, plans.at)}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={button} onClick={() => void send()} disabled={busy !== null || sendable.length === 0} data-send>
                  {busy === "send" ? "Sending…" : sendable.length === 0 ? "Nothing to send" : `Send to ${sendable.map((p) => p.label).join(", ")}`}
                </button>
                <button type="button" className={button} onClick={() => setPlans(null)} disabled={busy !== null}>Back</button>
              </div>
            </>
          )}
        </div>
      )}
      {results && (
        <ul className="mt-2 flex flex-col gap-1" data-results>
          {results.length === 0 && <li className="text-xs text-muted">Nothing sent</li>}
          {results.map((r) => (
            <li key={r.key} className="text-xs" data-result={r.key} data-outcome={r.outcome}>
              <span className="text-body">{r.label}: </span><span className={OUTCOME[r.outcome].tone}>{OUTCOME[r.outcome].word}</span>
              {r.words !== "Sent." && <span className="text-muted"> — {r.words}</span>}
              {r.outcome === "reconnect" && view?.canReconnect !== false && r.key !== "streamplace" && (
                <button type="button" className="ml-1 text-2xs underline" onClick={() => void reconnect(r.key)}>Reconnect {r.label}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {hasYoutube && view && view.youtubeUnits > 0 && !plans && <p className="mt-1 text-2xs text-muted" data-read-units>Reading: {view.youtubeUnits} YouTube units</p>}
      </Fold>
      </div>
      {error && <p className="mt-2 text-2xs text-red-400" role="alert">{error}</p>}
    </section>
  );
}

/** The way back for a platform the card cannot write: the existing connect flow. Only the
 *  streamer's own account can reconnect it (another admin would link their own channel). */
function Fix({ r, canReconnect, onReconnect }: { r: { key: string; label: string; status: string }; canReconnect: boolean; onReconnect: (p: string) => void }) {
  if (r.status !== "reconnect" && r.status !== "link") return null;
  if (!canReconnect || r.key === "streamplace") {
    return <p className="text-muted">The streamer {r.status === "link" ? "links" : "reconnects"} it in Linked accounts (their profile card).</p>;
  }
  return (
    <button type="button" className="mt-0.5 text-2xs text-body underline hover:text-strong" onClick={() => onReconnect(r.key)} data-reconnect={r.key}>
      {r.status === "link" ? "Link" : "Reconnect"} {r.label}
    </button>
  );
}

function ReadRow({ r, canReconnect, onReconnect }: { r: InfoRead; canReconnect: boolean; onReconnect: (p: string) => void }) {
  let line: string;
  if (r.status !== "ready") line = r.why;
  else if (r.now.platform === "youtube") line = r.now.broadcast ? `Edits ${r.now.broadcast.live ? "the live stream" : `the stream scheduled for ${when(r.now.broadcast.scheduledStartTime)}`}.` : "No scheduled stream to edit — a start time makes a new one.";
  else if (r.now.platform === "streamplace") line = r.now.record ? "Edits the stream that is on now." : "No stream open";
  else line = r.now.title ? `Now: ${r.now.title}${r.now.categoryName ? ` · ${r.now.categoryName}` : ""}` : "Ready.";
  return (
    <li className="py-1.5 text-2xs" data-read={r.key} data-status={r.status}>
      <div className="flex items-center gap-2"><PlatformIcon platform={r.key} size={14} /><span className="text-xs text-body">{r.label}</span></div>
      <div className="pl-6 text-muted">
        <p className={r.status === "ready" ? "break-words" : "break-words text-amber-300"}>{line}</p>
        <Fix r={r} canReconnect={canReconnect} onReconnect={onReconnect} />
      </div>
    </li>
  );
}

function PlanRow({ p, on, onTick, canReconnect, onReconnect }: { p: PlatformPlan; on: boolean; onTick: (on: boolean) => void; canReconnect: boolean; onReconnect: (p: string) => void }) {
  return (
    <li className="py-1.5 text-2xs" data-plan={p.key}>
      <label className="flex min-h-6 items-center gap-2">
        <input type="checkbox" checked={on && !!p.request} disabled={!p.request} onChange={(e) => onTick(e.target.checked)} aria-label={`Send to ${p.label}`} data-tick={p.key} />
        <PlatformIcon platform={p.key} size={14} />
        <span className="text-xs text-body">{p.label}</span>
        {p.target && <span className="min-w-0 truncate text-muted">· {p.target}{p.targetAt && p.target !== "the live stream" ? ` (${when(p.targetAt)})` : ""}</span>}
      </label>
      <div className="pl-6 text-muted">
        {p.targetDetail && <p className="break-words text-secondary" data-target-detail>{p.targetDetail}</p>}
        {p.blocked && <p className="break-words text-amber-300" data-blocked>{p.blocked}</p>}
        {!p.blocked && p.changes.length === 0 && <p>Nothing to change.</p>}
        {p.changes.map((c) => (
          <p key={c.field} className="break-words" data-change={c.field}>
            <span className="text-secondary">{FIELD[c.field]}:</span> <span className="line-through decoration-faint">{showValue(c.field, c.from)}</span> → <span className="text-body">{showValue(c.field, c.to)}</span>
          </p>
        ))}
        {p.notes.map((n) => <p key={n} className="break-words text-muted" data-note>{n}</p>)}
        {p.units > 0 && p.request && <p className="text-muted">{p.units} YouTube units</p>}
        <Fix r={p} canReconnect={canReconnect} onReconnect={onReconnect} />
      </div>
    </li>
  );
}
