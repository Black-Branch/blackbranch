"use client";
// The Stream tab's ONE Platforms card (#247: the site's side and the chat readers merged). Per
// platform one row:
//   • the platform's mark and name, its live detection (Live / Offline / Scheduled for <time> /
//     Can't tell and why — ingestReaders.ts), and its embed switch (the watch page's live sources —
//     one setting, player.embedsOff, written through the Admin Panel's own writer);
//   • its chat reader: reading / starting / failed with the one-line reason / off, and since when;
//   • its current title where a key the site holds can read it, a link to the platform's own page,
//     and — for a platform the site can write (Twitch, Kick, YouTube, Streamplace) — Change: that
//     platform's own title (and category where it has one) set in its row, sent through the Stream
//     info route with ONLY that platform ticked (task 85). The route writes only a platform whose
//     link is ready; anything else comes back as the plan's own reason, said on that row. The Stream
//     info card above still sets every platform at once.
// Two reads, each on its own clock: the platforms every 2 min (titles are cached on the server),
// the readers every 30 s (a reader that is starting settles within two minutes) — both only while
// the tab is open and the page visible, and both on Refresh. Phone first: a row folds, it never
// widens the pane.
import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { agoLabel } from "@/app/lib/relativeTime";
import { Toggle } from "@/app/components/SettingsControls";
import PlatformIcon from "@/app/components/PlatformIcon";
import type { PlatformKey, PlatformRow } from "@/app/lib/streamStats";
import { INFO_FIELDS, type InfoPlatform, type PlatformPlan, type StreamInfoForm } from "@/app/lib/streamInfo";
import type { SendResult } from "@/app/lib/streamInfoPlatforms";
import { readersView, type LiveChip, type ReadersReply, type ReaderState } from "./ingestReaders";
import { mergePlatformRows, stillLiveAlone, type MergedPlatformRow } from "./platformsView";
import { AdminJump, placeFromAdminHref } from "./AdminJump";
import { Card, Fold } from "@/app/components/chrome";

const TITLE_POLL_MS = 2 * 60_000;
const READER_POLL_MS = 30_000;
const WORD: Record<ReaderState, { label: string; tone: string }> = {
  running: { label: "Reading", tone: "text-emerald-300" },
  starting: { label: "Starting", tone: "text-amber-300" },
  failed: { label: "Failed", tone: "text-red-400" },
  off: { label: "Off", tone: "text-muted" },
};
const LIVE_TONE: Record<LiveChip["state"], string> = {
  live: "border-emerald-400/40 text-emerald-300",
  offline: "border-edge text-muted",
  upcoming: "border-sky-400/40 text-sky-300",
  unknown: "border-amber-400/40 text-amber-300",
};

/** Load `fn` when the tab opens and every `ms` while it is open and the page visible. */
function useTabPoll(active: boolean, ms: number, fn: () => void) {
  useEffect(() => {
    if (!active) return;
    fn();
    const t = setInterval(() => { if (document.visibilityState === "visible") fn(); }, ms);
    return () => clearInterval(t);
  }, [active, ms, fn]);
}

export function StreamPlatforms({ active }: { active: boolean }) {
  const [rows, setRows] = useState<PlatformRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadSite = useCallback(() => {
    getJson<{ platforms: PlatformRow[] }>("/api/admin/stream/platforms")
      .then((d) => { setRows(d.platforms); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);
  // The readers' answer, with the moment it arrived: "since" labels read that, never the clock in render.
  const [got, setGot] = useState<{ reply: ReadersReply; at: number } | null>(null);
  const [readersFailed, setReadersFailed] = useState(false);
  const loadReaders = useCallback(() => {
    getJson<ReadersReply>("/api/admin/stream/readers")
      .then((reply) => { setGot({ reply, at: Date.now() }); setReadersFailed(false); })
      .catch(() => setReadersFailed(true));
  }, []);
  useTabPoll(active, TITLE_POLL_MS, loadSite);
  useTabPoll(active, READER_POLL_MS, loadReaders);

  const v = readersView(got?.reply ?? null);
  const merged = mergePlatformRows(rows, v.kind === "ok" ? v.rows : []);
  const embeds = (rows ?? []).filter((r) => r.embed);
  const onCount = embeds.filter((r) => r.embed!.on).length;
  async function flip(r: PlatformRow) {
    if (!r.embed) return;
    const off = embeds.filter((x) => (x.key === r.key ? x.embed!.on : !x.embed!.on)).map((x) => x.embed!.source);
    setSaving(r.key);
    setError(null);
    try {
      const res = await postJson("/api/admin/instance/player.embedsOff", { value: off }, "PUT");
      if (!res.ok) setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Could not save");
      loadSite();
    } catch {
      setError("Could not save — the site did not answer");
    } finally {
      setSaving(null);
    }
  }

  return (
    // Each line below keeps its own top margin: which one comes first depends on what answered, and
    // the first one's meets the title line's in the card's block flow (both 8 px).
    <Card size="compact" title="Platforms"
      action={<button type="button" onClick={() => { loadSite(); loadReaders(); }} className="text-2xs text-muted underline hover:text-strong">Refresh</button>}
      data-section="platforms">
      {/* What the chat reader service said as a whole, above the rows it would have filled. */}
      {v.kind === "unreachable" ? (
        <p className="mt-2 text-xs text-red-400" data-readers="unreachable">The chat reader service did not answer — no platform chat is coming in through it. On a bundled install: blackbranch logs stream-ingest.</p>
      ) : v.kind === "unknown" ? (
        <p className="mt-2 text-2xs text-muted" data-readers="unknown">{readersFailed ? "Couldn't ask the chat reader service." : got ? "The chat reader service answered in a shape this page does not know." : "Checking the chat readers…"}</p>
      ) : v.rows.length === 0 ? (
        <p className="mt-2 text-2xs text-muted" data-readers="none">No platform is set up to read chat from. <AdminJump place="youtube">Admin → Platforms</AdminJump></p>
      ) : null}
      {rows === null && <p className="mt-2 text-xs text-muted">{failed ? "Couldn't load the platforms." : "Loading…"}</p>}
      {merged.length > 0 && (
        <ul className="mt-2 divide-y divide-edge" data-readers={v.kind === "ok" && v.rows.length > 0 ? "ok" : undefined}>
          {merged.map((m) => (
            <Row key={m.key} m={m} at={got?.at ?? null} stillLive={m.key === "youtube" && stillLiveAlone(merged)}
              switchDisabled={saving !== null || (!!m.site?.embed?.on && onCount <= 1)} onFlip={(r) => void flip(r)} />
          ))}
        </ul>
      )}
      {error && <p className="mt-2 text-2xs text-red-400" role="alert">{error}</p>}
      {v.kind === "ok" && v.bot !== null && <p className="mt-2 text-2xs text-muted"><span data-bot>Chat bot: {v.bot === "running" ? "running" : "off"}</span></p>}
    </Card>
  );
}

function Row({ m, at, switchDisabled, onFlip, stillLive }: { m: MergedPlatformRow; at: number | null; switchDisabled: boolean; onFlip: (r: PlatformRow) => void; stillLive: boolean }) {
  const s = m.site;
  const r = m.reader;
  // YouTube still live after every other platform stopped: the row's own
  // status says it, not a note (task 101 review D).
  const head = stillLive && r?.live ? "Still live" : r?.live?.head;
  return (
    <li className="py-2 first:pt-0 last:pb-0" data-platform={m.key}>
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
        <PlatformIcon platform={m.key} size={14} />
        <span className="text-xs text-body">{m.label}</span>
        {r?.live && (
          <span data-live={r.live.state} data-stale={r.live.stale ? "" : undefined}
            data-still-live={stillLive ? "" : undefined}
            className={`inline-block min-w-0 max-w-full rounded border px-1.5 py-px text-2xs break-words ${stillLive ? LIVE_TONE.unknown : LIVE_TONE[r.live.state]}`}>{head}</span>
        )}
        {s && !s.setUp && (
          <AdminJump place={placeFromAdminHref(s.setupHref)} className="text-2xs text-muted underline hover:text-strong">Not set up — set it up</AdminJump>
        )}
        {s?.embed && (
          <span className="ml-auto flex items-center gap-2 text-2xs text-muted">
            <span>Embed</span>
            <Toggle
              on={s.embed.on}
              label={`${s.label} on the watch page`}
              // The last source on cannot be switched off: a player with no source is a dark site.
              disabled={switchDisabled}
              onToggle={() => onFlip(s)}
            />
          </span>
        )}
      </div>
      <div className="pl-6 text-2xs text-muted">
        {r?.live?.why && <p className="text-amber-300 break-words" data-live-why>Can&apos;t tell: {r.live.why}</p>}
        {r?.state && (
          <p data-reader={m.key} data-state={r.state}>
            Chat reader: <span className={WORD[r.state].tone}>{WORD[r.state].label}</span>
            {r.since && at !== null && r.state !== "off" ? <span> · {agoLabel(r.since, at)}</span> : null}
          </p>
        )}
        {r?.state === "failed" && <p className="text-red-300 break-words" data-reader-error>{r.error ?? "No reason given."}</p>}
        {r?.live?.note && <p className="text-amber-300 break-words" data-live-note>{r.live.note}</p>}
        {s?.setUp && (
          <>
            {s.title ? (
              <p className="text-xs text-body break-words" data-title>{s.title}{s.category ? <span className="text-muted"> · {s.category}</span> : null}</p>
            ) : (
              <p>{s.titleNote}</p>
            )}
            {writable(s.key) ? <RowChange row={s} platform={s.key} /> : (
              // The site cannot write this platform's title: the row's one way there is the action
              // itself, a link (task 101 review D). Nowhere else does a row link out.
              s.manageUrl
                ? <p data-no-write><a href={s.manageUrl} target="_blank" rel="noopener" className="underline hover:text-strong">Change the title on {s.label} ↗</a></p>
                : <p data-no-write>The site can&apos;t change the title on {s.label}.</p>
            )}
          </>
        )}
      </div>
    </li>
  );
}

const writable = (k: PlatformKey): k is InfoPlatform => Object.prototype.hasOwnProperty.call(INFO_FIELDS, k);
const RESULT_WORD: Record<SendResult["outcome"], { word: string; tone: string }> = {
  sent: { word: "Sent", tone: "text-emerald-300" },
  partly: { word: "Partly sent", tone: "text-amber-300" },
  refused: { word: "Refused", tone: "text-red-400" },
  failed: { word: "Not sent", tone: "text-red-400" },
  reconnect: { word: "Not sent", tone: "text-amber-300" },
};
type RowSaid = { outcome: SendResult["outcome"] | "blocked" | "nothing"; words: string };
const fieldInput = "h-7 w-full min-w-0 rounded-md border border-edge bg-surface-2 px-2 text-xs text-body";
const fieldButton = "inline-flex h-7 items-center rounded-md border border-edge bg-surface-2 px-2.5 text-xs text-body hover:bg-surface-3 disabled:opacity-50";

/** What the route answered for this one platform: its send's result, else why nothing was sent. */
function saidFor(key: InfoPlatform, reply: { plans?: PlatformPlan[]; results?: SendResult[] | null }): RowSaid {
  const r = reply.results?.find((x) => x.key === key);
  if (r) return { outcome: r.outcome, words: r.words };
  const p = reply.plans?.find((x) => x.key === key);
  if (p?.blocked) return { outcome: "blocked", words: p.blocked };
  if (p?.notes.length) return { outcome: "nothing", words: p.notes.join(" ") };
  return { outcome: "nothing", words: "Nothing to change." };
}

/** One platform's own title (and category where it takes one), set from its row. */
function RowChange({ row, platform }: { row: PlatformRow; platform: InfoPlatform }) {
  const hasCategory = INFO_FIELDS[platform].includes("category");
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(row.title ?? "");
  const [category, setCategory] = useState(row.category ?? "");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<RowSaid | null>(null);
  async function save() {
    setBusy(true);
    setSaid(null);
    // Only this platform's fields; an empty one writes nothing (streamInfo.ts planPlatform).
    const form: StreamInfoForm = { title: title.trim(), category: hasCategory ? category.trim() : "", tags: [], description: "", scheduledStart: null };
    const body = new FormData();
    body.set("form", JSON.stringify(form));
    body.set("send", JSON.stringify([platform]));
    try {
      const res = await fetch("/api/admin/stream/info", { method: "POST", body });
      const reply = (await res.json().catch(() => null)) as ({ plans?: PlatformPlan[]; results?: SendResult[] | null; error?: string }) | null;
      if (!res.ok || !reply) setSaid({ outcome: "failed", words: reply?.error ?? `The site answered ${res.status}.` });
      else setSaid(saidFor(platform, reply));
    } catch {
      setSaid({ outcome: "failed", words: "The site did not answer." });
    } finally {
      setBusy(false);
    }
  }
  const tone = said && said.outcome !== "blocked" && said.outcome !== "nothing" ? RESULT_WORD[said.outcome] : null;
  return (
    <div className="mt-0.5">
      <Fold open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSaid(null); }}
        summary={`Change ${hasCategory ? "title or category" : "title"} here`}>
        <form className="grid gap-1" data-change={platform} onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="grid gap-0.5"><span>Title on {row.label}</span>
            <input className={fieldInput} value={title} onChange={(e) => setTitle(e.target.value)} data-change-field="title" />
          </label>
          {hasCategory && (
            <label className="grid gap-0.5"><span>Category on {row.label}</span>
              <input className={fieldInput} value={category} onChange={(e) => setCategory(e.target.value)} data-change-field="category" />
            </label>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className={fieldButton} disabled={busy}>{busy ? "Sending…" : `Send to ${row.label}`}</button>
          </div>
        </form>
      </Fold>
      {said && (
        <p className="mt-0.5 break-words" data-change-result data-outcome={said.outcome} role="status">
          {tone && <span className={tone.tone}>{tone.word} · </span>}{said.words}
        </p>
      )}
    </div>
  );
}
