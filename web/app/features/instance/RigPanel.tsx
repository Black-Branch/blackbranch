"use client";

// Admin Panel → Utility → OBS: the rig page. The one browser source OBS
// needs — its address with this site's key (copy, regenerate), a light for whether a rig page is
// connected now and since when, test buttons that send a made-up clip down the real path, and the
// scenes the page reported, each a button that switches OBS through it.
//
// ONE component, two mounts: Admin Panel → Utility → OBS (the whole page) and the Stream tab's OBS
// card (`frame`: the stream view's card look, the status light, scene buttons and the tests — the
// address and its key stay on the admin page, out of a screen that is on stream). Both send the same
// actions to the same route, so a scene switch drives OBS the same way from either.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { RigView } from "@/app/lib/rig/rigAdmin";
import { SettingRow, CardTitle, StateLabel } from "@/app/components/SettingRows";
import { card, btn, chip, ago } from "./parts";

const POLL_MS = 5_000;
// obsstudio.getControlLevel() → the words OBS's "Page permissions" list uses.
const LEVEL_WORDS = ["No access to OBS", "Read access to OBS status", "Read access to user information", "Basic access to OBS", "Advanced access to OBS", "Full access to OBS"];
const ADVANCED = 4;
/** The page's permission is below Advanced: scenes cannot be switched through it. */
const SCENES_NEED = "Scenes need Advanced access";
/** Where sound plays, as a value (task 103: what each means is the wiki's). */
const SINK_WORDS: Record<NonNullable<RigView["sink"]>, string> = {
  satellite: "the audio satellite",
  rig: "the rig page",
  local: "this server",
};
const SCENE_REFUSED: Record<string, string> = {
  not_connected: "no rig page is connected",
  no_permission: "the rig page's permission is below \"Advanced access to OBS\"",
  unknown_scene: "OBS did not report that scene",
  off: "OBS control is switched off",
};

function Light({ on, label, small = false }: { on: boolean; label: string; small?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${small ? "text-2xs" : "text-sm"} text-body`} data-rig-light={on ? "on" : "off"}>
      <span aria-hidden className={`inline-block size-2.5 rounded-full ${on ? "bg-emerald-400" : "bg-surface-3 ring-1 ring-edge"}`} />
      {label}
    </span>
  );
}

/** The Stream tab's card classes, handed in so this feature does not reach into that one. */
type Frame = { card: string; title: string };

export default function RigPanel({ note: noteProp, frame, active = true }: {
  /** The Admin Panel's status line; without one (the Stream tab) the card shows its own. */
  note?: (m: string) => void;
  /** Set = the Stream tab's compact card. */
  frame?: Frame;
  /** The Stream tab polls only while it is the open tab and the page is visible. */
  active?: boolean;
}) {
  const [said, setSaid] = useState<string | null>(null);
  const note = noteProp ?? setSaid;
  const [view, setView] = useState<RigView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);

  const load = useCallback(() => {
    getJson<RigView>("/api/admin/rig", { cache: "no-store" })
      .then((v) => { setView(v); setError(null); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "could not load"));
  }, []);
  useEffect(() => {
    if (!active) return;
    load();
    // The admin page polls as it always has; the stream card skips a hidden page.
    const t = setInterval(() => { if (!frame || document.visibilityState === "visible") load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load, active, frame]);

  const act = async (what: string, body: Record<string, unknown>, done: (b: Record<string, unknown>) => string) => {
    setBusy(what);
    try {
      const res = await postJson("/api/admin/rig", body);
      const b = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
      if (res.ok) note(done(b));
      else note(typeof b.code === "string" ? `Not switched: ${SCENE_REFUSED[b.code] ?? b.code}.` : `Failed: ${typeof b.error === "string" ? b.error : res.status}`);
    } catch { note("Failed: the site did not answer"); }
    setBusy(null);
    load();
  };

  const copy = () => {
    if (!view?.url) return;
    const p = navigator.clipboard?.writeText(view.url);
    if (!p) { setCopied("failed"); return; }
    p.then(() => setCopied("copied"), () => setCopied("failed")).finally(() => setTimeout(() => setCopied(null), 1800));
  };

  if (frame) return <StreamCard frame={frame} view={view} error={error} busy={busy} said={noteProp ? null : said} act={act} />;
  if (error) return <section className={card}><p className="text-sm text-red-300">Could not read the rig page&apos;s state: {error}</p></section>;
  if (!view) return <section className={card}><p role="status" className="text-sm text-muted">Loading the rig page…</p></section>;
  if (!view.on) {
    // Its state as a word (the row rules' rule 5); what to do is one line, since the switch is right above.
    return (
      <section className={card} data-rig-panel="off">
        <div className="flex flex-wrap items-center gap-2"><CardTitle title="The rig page" /><StateLabel>{view.error ? "Not available" : "Off"}</StateLabel></div>
        {/* Off is the label: the switch and its restart state are the card right above (task 103). */}
        {view.error && <p className="mt-0.5 text-xs text-secondary">Not available: {view.error}.</p>}
      </section>
    );
  }

  const level = maxLevel(view);
  const masked = view.url ? view.url.replace(/key=[^&]+/, "key=••••••••") : "";

  // The row rules: one line per thing; the one warning a person must see (the key in the address,
  // which they would lose control of) left in the open as one line.
  return (
    <section className={card} data-rig-panel="on">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle title="The rig page" />
        <Light on={view.connected > 0} label={connectedLabel(view)} />
      </div>
      <ul className="mt-2">
        <li className="py-1.5">
          <SettingRow layout="stack" name="Browser source address"
            control={
              <>
                <code className="min-w-0 flex-1 basis-64 rounded-md border border-edge bg-surface-2 px-2 py-0.5 text-xs text-strong break-all" data-rig-url>{shown ? view.url : masked}</code>
                <button type="button" className={btn} onClick={() => setShown((s) => !s)} aria-pressed={shown}>{shown ? "Hide" : "Show"}</button>
                <button type="button" className={`${btn} w-20`} onClick={copy} aria-live="polite" disabled={!view.url}>{copied === "copied" ? "Copied" : copied === "failed" ? "Not copied" : "Copy"}</button>
                <button type="button" className={btn} disabled={busy !== null}
                  onClick={() => { if (window.confirm("Make a new key? The current address stops working at once, and OBS needs the new one.")) void act("key", { action: "regenerate" }, () => "New key made."); }}>
                  Regenerate
                </button>
              </>
            }>
            <p className="mt-1 text-xs text-secondary" data-rig-key-warning>Keep it out of screenshots and chat: it lets a page play sound into your stream.</p>
          </SettingRow>
        </li>
        {view.connected > 0 && (
          <li className="border-t border-edge py-1.5">
            <SettingRow layout="line" name="Page permission" control={
              <>
                <span className="text-xs text-body">{level == null ? "Not reported" : LEVEL_WORDS[level] ?? level}</span>
                {/* Too low for scene switching: a state on the row, not a how-to (task 103). */}
                {level != null && level < ADVANCED && <StateLabel tone="warn">{SCENES_NEED}</StateLabel>}
                {view.scene && <StateLabel>On air: {view.scene}</StateLabel>}
              </>
            } />
          </li>
        )}
        {view.scenes.length > 0 && (
          <li className="border-t border-edge py-1.5">
            <SettingRow layout="line" name="Switch scene" control={<Scenes view={view} level={level} busy={busy} act={act} />} />
          </li>
        )}
        <li className="border-t border-edge py-1.5">
          <SettingRow layout="line" name="Test" control={<Tests view={view} busy={busy} act={act} />} />
        </li>
      </ul>
    </section>
  );
}

type Act = (what: string, body: Record<string, unknown>, done: (b: Record<string, unknown>) => string) => Promise<void>;

const maxLevel = (view: RigView) => view.pages.reduce<number | null>((m, p) => (p.level == null ? m : Math.max(m ?? 0, p.level)), null);
const connectedLabel = (view: RigView) => {
  const first = view.pages[0] ?? null;
  return view.connected > 0
    ? `Connected${view.connected > 1 ? ` (${view.connected} pages)` : ""} since ${first ? new Date(first.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "?"} · ${ago(first?.since)}`
    : "Not connected";
};

/** The scene buttons — the same on both mounts. */
function Scenes({ view, level, busy, act }: { view: RigView; level: number | null; busy: string | null; act: Act }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="OBS scenes">
      {view.scenes.map((s) => (
        <button key={s} type="button" className={`${btn} ${s === view.scene ? "border-edge-bright text-strong" : ""}`} aria-pressed={s === view.scene}
          disabled={busy !== null || (level ?? 0) < ADVANCED} onClick={() => void act(`scene:${s}`, { action: "scene", name: s }, () => `Asked OBS to show ${s}.`)}>
          {s}
        </button>
      ))}
    </div>
  );
}

/** Test voice and Test sound — the same on both mounts. */
function Tests({ view, busy, act }: { view: RigView; busy: string | null; act: Act }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={btn} disabled={busy !== null} onClick={() => void act("voice", { action: "test", what: "voice" }, () => "Test voice sent.")}>Test voice</button>
      <button type="button" className={btn} disabled={busy !== null} onClick={() => void act("sound", { action: "test", what: "sound" }, () => "Test sound sent.")}>Test sound</button>
      {view.sink && <span className={`${chip} text-secondary`} data-rig-sink>Plays on {SINK_WORDS[view.sink]}</span>}
    </div>
  );
}

/** The Stream tab's card: the light, the scenes, the tests, and what the last tap did. */
function StreamCard({ frame, view, error, busy, said, act }: { frame: Frame; view: RigView | null; error: string | null; busy: string | null; said: string | null; act: Act }) {
  const level = view ? maxLevel(view) : null;
  return (
    <section className={frame.card} data-section="obs" data-rig-panel={view ? (view.on ? "on" : "off") : undefined}>
      <div className={frame.title}>
        <span>OBS</span>
        {view?.on && <span className="normal-case tracking-normal font-normal"><Light on={view.connected > 0} label={connectedLabel(view)} small /></span>}
        {view && !view.on && !view.error && <span className="normal-case tracking-normal font-normal"><StateLabel>Off</StateLabel></span>}
      </div>
      {error ? (
        <p className="mt-2 text-xs text-red-300">Could not read the rig page&apos;s state: {error}</p>
      ) : !view ? (
        <p role="status" className="mt-2 text-xs text-muted">Loading…</p>
      ) : !view.on ? (
        view.error ? <p className="mt-2 text-xs text-muted">Not available: {view.error}.</p> : null
      ) : (
        <div className="mt-2 space-y-2">
          {view.connected > 0 && level != null && level < ADVANCED && <StateLabel tone="warn">{SCENES_NEED}</StateLabel>}
          {view.scenes.length > 0 && <Scenes view={view} level={level} busy={busy} act={act} />}
          <Tests view={view} busy={busy} act={act} />
        </div>
      )}
      {said && <p role="status" className="mt-1.5 text-2xs text-body-dim break-words">{said}</p>}
    </section>
  );
}
