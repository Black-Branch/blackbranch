"use client";

// Admin Panel → Utility → Announcements, the page's own card (the module switch and the separate
// account are key cards beside it): the SETUP — who it posts as (Post as: the admin's own account,
// one press, or a separate account whose id and token are the key card below), the room picker (one of the community's rooms), the Doctor's
// verdict on the account and the room, Check · Join · Test (a marked line, never a ping). The
// everyday controls (the two switches, the go-live message, posting by hand, the newest posts) are
// the Stream tab's Announcement card (features/stream/StreamAnnounce.tsx); a line here takes you
// there. The token never reaches this page.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { AnnounceView } from "@/app/lib/announce/announceServer";
import type { AnnouncementView } from "@/app/lib/announce/announcer";
import { postOutcome } from "@/app/lib/announce/postOutcome";
import { openStreamTab } from "@/app/lib/streamTabLink";
import { SettingRow, StateLabel, LockMark } from "@/app/components/SettingRows";
import { card, h2, btn, input } from "./parts";

type Answer = Record<string, unknown>;
const TONE: Record<AnnounceView["check"]["status"], string> = { ok: "text-emerald-300", warn: "text-amber-300", fail: "text-red-300", grey: "text-secondary" };

/** `onLeave`: the Admin window steps aside once the Stream tab is open (absent on the /admin page).
 *  `onChanged`: the page's key cards read the settings again (the separate account's card shows or
 *  hides with Post as). */
export default function AnnouncePanel({ note, onLeave, onChanged }: { note: (m: string) => void; onLeave?: () => void; onChanged?: () => void }) {
  const [view, setView] = useState<AnnounceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [room, setRoom] = useState("");

  const load = useCallback(() => {
    getJson<AnnounceView>("/api/admin/announce", { cache: "no-store" })
      .then((v) => { setView(v); setError(null); setRoom((r) => r || v.roomId || ""); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "could not load"));
  }, []);
  useEffect(() => { load(); }, [load]);

  const post = async (what: string, body: Answer): Promise<Answer | null> => {
    setBusy(what);
    try {
      const res = await postJson("/api/admin/announce", body);
      const b = ((await res.json().catch(() => ({}))) ?? {}) as Answer;
      if (!res.ok) { note(`Not done: ${typeof b.error === "string" ? b.error : `the site answered ${res.status}`}.`); return null; }
      return b;
    } catch { note("Not done: the site did not answer."); return null; }
    finally { setBusy(null); load(); }
  };
  const saveRoom = async () => {
    setBusy("room");
    try {
      const res = await postJson(`/api/admin/instance/${encodeURIComponent("announce.roomId")}`, { value: room }, "PUT");
      const b = (await res.json().catch(() => ({}))) as { error?: string };
      note(res.ok ? "Room saved." : `Not saved: ${b.error ?? `the site answered ${res.status}`}.`);
    } catch { note("Not saved: the site did not answer."); }
    finally { setBusy(null); load(); }
  };
  const choose = async (value: "me" | "account") => {
    setBusy("as");
    try {
      const res = await postJson(`/api/admin/instance/${encodeURIComponent("announce.as")}`, { value }, "PUT");
      const b = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) note(`Not saved: ${b.error ?? `the site answered ${res.status}`}.`);
    } catch { note("Not saved: the site did not answer."); }
    finally { setBusy(null); load(); onChanged?.(); }
  };
  const enrolMe = async (replacing: string | null) => {
    if (replacing && !window.confirm(`The announcements post as ${replacing} now. Post as you instead? Their announcements session is ended.`)) return;
    const b = await post("useMe", { action: "useMe" });
    if (b) note("Posting as you.");
  };
  const stopMe = async () => {
    const b = await post("stopMe", { action: "stopMe" });
    if (b) note("Stopped.");
  };
  const toStreamTab = () => {
    if (openStreamTab()) onLeave?.();
    else note("The Stream tab is on the main page.");
  };

  if (error) return <section className={card}><p className="text-sm text-red-300">Could not read the announcements: {error}</p></section>;
  if (!view) return <section className={card}><p role="status" className="text-sm text-muted">Loading the announcements…</p></section>;
  if (!view.on) {
    return (
      // Off is the label; the switch is the card at the top of this page (task 103).
      <section className={card} data-announce-panel="off">
        <div className="flex flex-wrap items-center gap-2"><h2 className={h2}>Room</h2><StateLabel>Off</StateLabel></div>
      </section>
    );
  }
  const working = busy !== null;
  const only = view.postAs?.only ?? null;
  const roomName = view.rooms.find((r) => r.id === view.roomId)?.name;
  return (
    <div className="space-y-4" data-announce-panel="on">
      {/* The everyday controls live in the Stream tab: one row that opens it, no list of what is there (task 103). */}
      <section className={card} data-announce-elsewhere>
        <SettingRow layout="line" name="Go-live message and posting" control={<button type="button" className={btn} onClick={toStreamTab}>Open the Stream tab</button>} />
      </section>

      <PostAs key={view.postAs.mode} view={view} working={working} choose={(v) => void choose(v)} enrolMe={(r) => void enrolMe(r)} stopMe={() => void stopMe()} />

      <section className={`${card} space-y-3`} aria-label="Room">
        <h2 className={h2}>Room</h2>
        <div className="flex flex-wrap gap-2">
          <select className={input} value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Announcements room" disabled={working || !!only}>
            <option value="">Choose a room…</option>
            {view.rooms.some((r) => r.canPost !== undefined) ? (
              <>
                <optgroup label="You can post here">{view.rooms.filter((r) => r.canPost).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup>
                <optgroup label="Other rooms">{view.rooms.filter((r) => !r.canPost).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup>
              </>
            ) : view.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            {view.roomId && !roomName && <option value={view.roomId}>{view.roomId} (unknown room)</option>}
          </select>
          <button type="button" className={btn} disabled={working || !!only || !room || room === view.roomId} onClick={() => void saveRoom()}>Save room</button>
        </div>
        {only && <p className="text-xs text-amber-300" data-announce-only>{only.change}</p>}
        <p className={`text-xs ${TONE[view.check.status]}`} data-announce-check={view.check.status}>{view.check.detail}</p>
        {view.check.status === "fail" && <p className="text-2xs text-muted">{view.check.fix}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} disabled={working} onClick={() => load()}>Check</button>
          {!only && <><button type="button" className={btn} disabled={working || !view.roomId}
            onClick={() => void post("join", { action: "join" }).then((b) => { if (b) note("Joined the room."); })}>Join</button>
          <button type="button" className={btn} disabled={working || !view.roomId}
            onClick={() => void post("test", { action: "test" }).then((b) => { const w = postOutcome(b?.post as AnnouncementView | undefined, "Test posted."); if (w) note(w); })}>Test, no ping</button></>}
        </div>
        {only && <p className="text-2xs text-muted" data-announce-only-post>{only.post}</p>}
      </section>
    </div>
  );
}

const sinceWords = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };

/** Post as: the admin's own account (the default; one press, nothing typed) or a separate account
 *  (its id and token are the key card below this page's cards). */
function PostAs({ view, working, choose, enrolMe, stopMe }: {
  view: AnnounceView; working: boolean; choose: (v: "me" | "account") => void; enrolMe: (replacing: string | null) => void; stopMe: () => void;
}) {
  const as = view.postAs;
  const you = as.you;
  const me = as.me;
  const locked = !!as.env;
  // Choosing Me from a separate account writes nothing: Use my account makes it so (the card is
  // keyed on the mode, so a saved change starts it afresh).
  const [picked, setPicked] = useState<"me" | "account">(as.mode);
  const pick = (v: "me" | "account") => {
    if (v === "me") { setPicked("me"); return; }
    if (as.mode === "me" && me && !window.confirm(`This ends ${me.name ?? me.userId}'s announcements session.`)) return;
    setPicked("account");
    if (as.mode !== "account") choose("account");
  };
  const named = (p: { userId: string; name: string | null }) => (p.name ? `${p.name} (${p.userId})` : p.userId);
  const mine = !!me && !!you && me.userId === you.userId;
  return (
    <section className={`${card} space-y-3`} aria-label="Post as" data-announce-post-as>
      <h2 className={h2}>Post as</h2>
      <div role="radiogroup" aria-label="Post as" className="flex flex-col gap-1.5">
        {(["me", "account"] as const).map((v) => (
          <label key={v} className="flex items-center gap-2 text-sm text-body">
            <input type="radio" name="announce-as" value={v} checked={picked === v} disabled={working || locked}
              onChange={() => { if (picked !== v) pick(v); }} />
            {v === "me" ? `Me${you ? ` (${you.name ?? you.userId})` : ""}` : "A separate account"}
          </label>
        ))}
      </div>
      {locked && <p className="flex items-center gap-1.5 text-xs text-secondary" data-announce-locked><LockMark /> Set on the server</p>}
      {picked === "me" ? (
        <div className="space-y-2">
          {me ? (
            <>
              <p className="text-xs text-secondary" data-announce-me>
                {mine ? `Posting as you, ${named(me)}, since ${sinceWords(me.since)}.` : `Posting as ${named(me)}, since ${sinceWords(me.since)}.`}
              </p>
              {(view.words?.leftOut ?? []).map((l) => (
                <p key={l.placeholder} className="text-xs text-amber-300 break-words" data-announce-left-out={l.placeholder}>{l.line}</p>
              ))}
            </>
          ) : as.available === "not_allowed" ? (
            <p className="text-xs text-amber-300" data-announce-me-unavailable>
              This server can&apos;t post as you: choose A separate account.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={working || (!me && as.available === "not_allowed")}
              onClick={() => enrolMe(me && !mine ? named(me) : null)}>{me && !mine ? "Use my account instead" : "Use my account"}</button>
            {me && <button type="button" className={btn} disabled={working} onClick={stopMe}>Stop using my account</button>}
          </div>
          {/* The one consequence kept: the site's own sign-in outlives a password change (task 103). */}
          {me && <p className="text-2xs text-muted" data-announce-session>Changing the password does not end this sign-in: Stop using my account does.</p>}
        </div>
      ) : null}
    </section>
  );
}
