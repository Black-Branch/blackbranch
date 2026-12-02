"use client";
// The Stream tab's Announcement card: the go-live announcement's everyday controls, beside the
// stream — "announce when the stream goes live", "ping everyone", the go-live message with a live
// preview of the exact post, posting an announcement by hand (asks before pinging), and the newest
// post only when it was not sent (no growing list: the room is the history, task 101). The SETUP (the module switch, the account, the room, Check · Join · Test, the Doctor's
// verdict) stays in Admin → Utility → Announcements; until it is done this card shows one line and
// the way there, never switches that would do nothing.
//
// Same settings keys and the same admin routes as the Admin Panel's writers: a switch or the
// message is PUT /api/admin/instance/<key>; a post is POST /api/admin/announce. Every route checks
// for an admin itself. The card reads only while the tab is the open one; nothing polls except while
// a post is still waiting.
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { FIELD, Toggle } from "@/app/components/SettingsControls";
import { LockMark, StateLabel } from "@/app/components/SettingRows";
import type { AnnounceView } from "@/app/lib/announce/announceServer";
import type { AnnouncementView } from "@/app/lib/announce/announcer";
import {
  DEFAULT_TEMPLATE, MAX_MANUAL, PLACEHOLDERS, announcementContent, renderTemplate, templateProblem,
} from "@/app/lib/announce/announceText";
import { postOutcome, SKIPPED_SWITCHED_OFF } from "@/app/lib/announce/postOutcome";
import { AdminJump } from "./AdminJump";
import { card, cardTitle } from "./StreamCharts";

const SETUP = "utility/announce";
const WAITING_POLL_MS = 15_000;
const button = "inline-flex h-6 shrink-0 items-center rounded-md border border-edge bg-surface-2 px-2 text-xs text-body hover:bg-surface-3 disabled:opacity-50";
const box = `${FIELD} h-auto w-full px-2 py-1 text-xs`;

/** One press's key: the same press sent twice is the same post. */
const newKey = () => `ann-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

type Reply = { ok: boolean; status: number; body: Record<string, unknown> };
async function send(url: string, method: "PUT" | "DELETE" | "POST", body?: unknown): Promise<Reply> {
  try {
    const res = await postJson(url, body, method);
    const b = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, body: b };
  } catch { return { ok: false, status: 0, body: {} }; }
}
const why = (r: Reply) => (typeof r.body.error === "string" ? r.body.error : r.status ? `the site answered ${r.status}` : "the site did not answer");

/** `infoTitle`: the title typed in the Stream info card, the preview's title while one is typed. */
export function StreamAnnounce({ active, infoTitle }: { active: boolean; infoTitle: string }) {
  const [view, setView] = useState<AnnounceView | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => {
    getJson<AnnounceView>("/api/admin/announce?preview=1", { cache: "no-store" })
      .then((v) => { setView(v); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => { if (active) load(); }, [active, load]);
  // A post still waiting is tried again by the site: read its outcome again while the tab is open.
  const waiting = !!view?.recent?.some((p) => p.status === "pending");
  useEffect(() => {
    if (!active || !waiting) return;
    const t = setTimeout(load, WAITING_POLL_MS);
    return () => clearTimeout(t);
  }, [active, waiting, view, load]);

  /** Write one of the card's settings; the switch shows what the server then holds. */
  const write = async (key: string, value: unknown, done: string) => {
    setBusy(key);
    const r = await send(`/api/admin/instance/${encodeURIComponent(key)}`, value === undefined ? "DELETE" : "PUT", value === undefined ? undefined : { value });
    setMsg(r.ok ? done : `Not saved: ${why(r)}.`);
    setBusy(null);
    load();
    return r.ok;
  };

  return (
    <section className={card} data-section="announce">
      <div className={cardTitle}>
        <span>Announcement</span>
        {view?.ready && <AdminJump place={SETUP} className="normal-case tracking-normal font-normal text-2xs text-muted underline hover:text-strong">Setup</AdminJump>}
      </div>
      {!view ? (
        <p className="mt-1 text-xs text-muted">{failed ? "Couldn't read the announcements." : "Loading…"}</p>
      ) : !view.on || !view.ready ? (
        <p className="mt-1 text-xs text-muted" data-announce-setup>
          {view.on ? `Not set up yet: ${view.check?.detail ?? "the site did not say why"}.` : "Off."}{" "}
          <AdminJump place={SETUP}>Set up</AdminJump>
        </p>
      ) : (
        <Controls view={view} infoTitle={infoTitle} busy={busy} write={write} setMsg={setMsg} setBusy={setBusy} reload={load} />
      )}
      {msg && <p role="status" className="mt-2 text-2xs text-body-dim break-words" data-announce-note>{msg}</p>}
    </section>
  );
}

function Controls({ view, infoTitle, busy, write, setMsg, setBusy, reload }: {
  view: AnnounceView; infoTitle: string; busy: string | null;
  write: (key: string, value: unknown, done: string) => Promise<boolean>;
  setMsg: (m: string) => void; setBusy: (b: string | null) => void; reload: () => void;
}) {
  const { onGoLive, ping } = view.everyday;
  const check = view.check;
  // A red verdict while the card shows its controls is the ping's power: it sits beside the ping.
  const pingRed = check.status === "fail";
  const as = view.postAs;
  const only = as?.only ?? null;
  const poster = as?.mode === "me" ? (as.me ? as.me.name ?? as.me.userId : null) : as?.account ?? null;
  return (
    <div className="mt-1.5 flex flex-col gap-2.5">
      {poster && <p className="text-2xs text-muted break-words" data-announce-poster>Posts as {poster}.</p>}
      <ul className="flex flex-col gap-1">
        <SwitchRow id="onGoLive" label="Announce when the stream goes live"
          held={onGoLive} busy={busy !== null} onFlip={() => void write("announce.onGoLive", !onGoLive.on, `Announce when the stream goes live: ${onGoLive.on ? "off" : "on"}.`)} />
        <SwitchRow id="ping" label="Ping everyone when the stream goes live"
          held={ping} lockedWhy={only?.change ?? null} busy={busy !== null} onFlip={() => void write("announce.ping", !ping.on, `Ping everyone: ${ping.on ? "off" : "on"}.`)}>
          {pingRed && <p className="text-2xs text-red-300 break-words" data-announce-check="fail">{check.detail}</p>}
        </SwitchRow>
      </ul>
      {check.status === "warn" && <p className="text-2xs text-amber-300 break-words" data-announce-check="warn">{check.detail}</p>}
      <Message view={view} infoTitle={infoTitle} busy={busy} write={write} lockedWhy={only?.change ?? null} />
      {only
        ? <p className="text-2xs text-amber-300 break-words" data-announce-only-post>{only.post}</p>
        : <PostByHand view={view} busy={busy} setBusy={setBusy} setMsg={setMsg} reload={reload} />}
      <LastFailed posts={view.recent ?? []} />
    </div>
  );
}

function SwitchRow({ id, label, held, lockedWhy = null, busy, onFlip, children }: {
  id: string; label: string; held: { on: boolean; env: string | null };
  /** Another admin's own account is in use: shown, not changeable here, with why. */
  lockedWhy?: string | null; busy: boolean; onFlip: () => void; children?: React.ReactNode;
}) {
  const locked = !!held.env || !!lockedWhy;
  return (
    <li className="flex flex-col gap-0.5" data-announce-row={id}>
      <div className="flex min-h-7 items-center gap-2">
        {locked
          ? <span className="inline-flex w-9 shrink-0 items-center gap-1 text-xs text-secondary" data-locked-switch><LockMark />{held.on ? "On" : "Off"}</span>
          // Not disabled while saving: a control disabled under focus drops it; the writer ignores a flip mid-save.
          : <Toggle on={held.on} onToggle={() => { if (!busy) onFlip(); }} label={label} />}
        <span className="min-w-0 text-xs text-body">{label}</span>
      </div>
      {/* A server-set switch is locked, said by the mark (task 101); another admin's own account says whose. */}
      {lockedWhy && !held.env && <p className="pl-11 text-2xs text-muted">{lockedWhy}</p>}
      {children && <div className="pl-11">{children}</div>}
    </li>
  );
}

function Message({ view, infoTitle, busy, write, lockedWhy = null }: {
  view: AnnounceView; infoTitle: string; busy: string | null; write: (key: string, value: unknown, done: string) => Promise<boolean>;
  lockedWhy?: string | null;
}) {
  const t = view.everyday.template;
  const saved = t.value ?? DEFAULT_TEMPLATE;
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const shown = draft ?? saved;
  const problem = editing ? templateProblem(draft) : null;
  const facts = view.preview;
  // Posting as someone else's own account: a title this admin types is not theirs, so not in it.
  const typed = view.words && !view.words.typedTitleCounts ? "" : infoTitle.trim();
  const leftOut = view.words?.leftOut ?? [];
  const post = facts
    ? announcementContent(renderTemplate(shown, { ...facts, title: typed || facts.title }), view.everyday.ping.on).body
    : null;
  const save = async () => { if (draft !== null && await write("announce.template", draft, "Go-live message saved.")) setDraft(null); };
  const resetToDefault = async () => { if (await write("announce.template", undefined, "Go-live message: back to the default.")) setDraft(null); };
  return (
    <div className="flex flex-col gap-1" data-announce-message>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="text-xs text-body">Go-live message</span>
        {!editing && !t.env && !lockedWhy && <button type="button" className={button} onClick={() => setDraft(saved)}>Edit</button>}
        {lockedWhy && !t.env && <span className="inline-flex items-center gap-1 text-2xs text-muted" data-announce-message-locked><LockMark />not yours to change</span>}
        {t.env && <LockMark />}
      </div>
      {editing && (
        <>
          <textarea className={`${box} min-h-16`} value={draft} maxLength={1000} onChange={(e) => setDraft(e.target.value)} aria-label="Go-live message" spellCheck={false} />
          <p className="flex flex-wrap gap-1.5 text-2xs text-muted" data-announce-placeholders>
            {PLACEHOLDERS.map((p) => <code key={p} className="text-body-dim">{`{${p}}`}</code>)}
          </p>
          {problem && <p className="text-2xs text-amber-300 break-words" data-announce-template-problem>Can&apos;t be used: {problem}.</p>}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={button} disabled={busy !== null || !!problem || draft === saved} onClick={() => void save()}>Save</button>
            <button type="button" className={button} disabled={busy !== null} onClick={() => setDraft(null)}>Cancel</button>
            {t.stored && <button type="button" className={button} disabled={busy !== null} onClick={() => void resetToDefault()}>Use the default</button>}
          </div>
        </>
      )}
      {post !== null ? (
        <>
          {/* A typed title not sent yet: the preview shows it, the post uses the platforms' — said as
              the preview's state (a label, rule 5), not as a sentence (task 101 review F). */}
          <p className="flex flex-wrap items-center gap-2 text-2xs text-muted">
            <span>Preview</span>
            {typed && typed !== (facts?.title ?? "") && <span data-announce-title-note><StateLabel tone="warn">Title not sent</StateLabel></span>}
          </p>
          <pre className="whitespace-pre-wrap break-words rounded-md border border-edge bg-surface-2 px-2 py-1.5 font-sans text-xs text-body" data-announce-preview>{post}</pre>
          {/* With the typed title, the title line no longer applies to the preview shown. */}
          {leftOut.filter((l) => !(typed && l.placeholder === "title")).map((l) => (
            <p key={l.placeholder} className="text-2xs text-muted break-words" data-announce-left-out={l.placeholder}>{l.line}</p>
          ))}
        </>
      ) : (
        <p className="text-2xs text-muted">Preview: waiting for the platforms.</p>
      )}
    </div>
  );
}

function PostByHand({ view, busy, setBusy, setMsg, reload }: {
  view: AnnounceView; busy: string | null; setBusy: (b: string | null) => void; setMsg: (m: string) => void; reload: () => void;
}) {
  const [text, setText] = useState("");
  const [ping, setPing] = useState(false);
  const key = useRef(newKey());
  const roomName = view.rooms.find((r) => r.id === view.roomId)?.name;
  const working = busy !== null;
  const go = async () => {
    if (ping && !window.confirm(`Post this and notify everyone in ${roomName ?? "the room"} (and @everyone on a linked Discord channel)?`)) return;
    setBusy("announce");
    const r = await send("/api/admin/announce", "POST", { action: "announce", text, ping, key: key.current });
    setBusy(null);
    reload();
    if (!r.ok) { setMsg(`Not done: ${why(r)}.`); return; }
    const p = r.body.post as AnnouncementView | undefined;
    const w = postOutcome(p, ping ? "Posted, and everyone was pinged." : "Posted.");
    if (w) setMsg(w);
    if (p?.status === "sent") { setText(""); setPing(false); key.current = newKey(); }
  };
  return (
    <div className="flex flex-col gap-1" data-announce-by-hand>
      <span className="text-xs text-body">Post an announcement</span>
      <textarea className={`${box} min-h-12`} maxLength={MAX_MANUAL} value={text} disabled={working}
        onChange={(e) => { setText(e.target.value); key.current = newKey(); }} aria-label="Announcement" placeholder="What to tell everyone" />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label className="inline-flex min-h-7 items-center gap-1.5 text-xs text-body">
          <input type="checkbox" checked={ping} disabled={working} aria-label="Ping everyone with this announcement"
            onChange={(e) => { setPing(e.target.checked); key.current = newKey(); }} />
          Ping everyone
        </label>
        <button type="button" className={button} disabled={working || !text.trim()} onClick={() => void go()}>Post</button>
      </div>
    </div>
  );
}

/** The newest post, only when it was not posted: that one needs doing something (rule 5). The
 *  history of posts is the announcements room itself; the tab keeps no growing list (task 101). */
/** The posts' one line (task 101: no list, no history). While the newest post is the one that went
 *  out, nothing. Otherwise the newest post that did NOT go out (failed, dropped, or skipped for a
 *  cause that is not the owner's own "go-live post off"), with its
 *  reason, until a later one goes out — a failure is never hidden by a newer one still waiting —
 *  and a post still waiting says so. (Review D: before, only a newest post that had failed showed.) */
function notSent(posts: readonly AnnouncementView[]): { missed: AnnouncementView | null; pending: AnnouncementView | null } {
  const sentAt = posts.findIndex((p) => p.status === "sent");
  const since = sentAt === -1 ? posts : posts.slice(0, sentAt);
  // Failed and dropped are faults; skipped only when the cause is not the owner's own setting.
  const fault = (p: AnnouncementView) => p.status === "failed" || p.status === "dropped" || (p.status === "skipped" && p.error !== SKIPPED_SWITCHED_OFF);
  return {
    missed: since.find(fault) ?? null,
    pending: posts[0]?.status === "pending" ? posts[0] : null,
  };
}

function LastFailed({ posts }: { posts: readonly AnnouncementView[] }) {
  const { missed, pending } = notSent(posts);
  if (!missed && !pending) return null;
  return (
    <>
      {pending && <p className="flex items-center gap-2 text-2xs text-muted" data-announce-pending><StateLabel>Posting</StateLabel></p>}
      {missed && <p className="text-2xs text-red-300 break-words" data-announce-last-failed>Last post not sent: {missed.error ?? missed.status}</p>}
    </>
  );
}
