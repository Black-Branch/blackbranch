"use client";

// Admin Panel › Site › Discord › Forum: the forum mirror. One site forum ↔ one Discord forum channel,
// both ways, new posts only. Pick the two, map the Discord tags to the site's, switch it on; the
// status says what was last mirrored each way and what could not be, and why. Task 103: what the
// mirror does and the privacy fine print are the wiki's; the card keeps the one consequence of
// switching it on, and the list of what was not mirrored sits behind one control.
//
// The route behind this checks is_admin itself; this component being admin-only is not the guard.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { MirrorView } from "@/app/lib/forumMirror/mirrorAdmin";
import { SettingRow, StateLabel, boxClass } from "@/app/components/SettingRows";
import { ago, btn, card, Fold, h2, h3 } from "./parts";

const URL_ = "/api/admin/community/discord/forum";

/** What the bridge carries, as a value (task 78): an older bridge carries words only. */
function carriesWords(c: NonNullable<MirrorView["carries"]>): string {
  if (!c.features.length) return "Carries words only";
  const mb = c.fileMax ? Math.floor(c.fileMax / (1024 * 1024)) : null;
  const parts = [
    c.features.includes("files") ? `pictures and files${mb && c.filesMax ? ` (${mb} MB, ${c.filesMax} a message)` : ""}` : null,
    c.features.includes("emoji") ? "emoji" : null,
    c.features.includes("reactions") ? "reactions" : null,
    c.features.includes("replies") ? "replies" : null,
  ].filter(Boolean);
  return `Carries words, ${parts.join(", ")}`;
}

export default function DiscordForumCard({ note }: { note: (m: string) => void }) {
  const [view, setView] = useState<MirrorView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState("");
  const [forum, setForum] = useState("");
  const [tags, setTags] = useState<Record<string, string>>({});
  const [on, setOn] = useState(false);
  // Files from Discord (task 78): copied at all, and the hour's budgets in MB.
  const [carry, setCarry] = useState(true);
  const [hourMb, setHourMb] = useState("500");
  const [authorHourMb, setAuthorHourMb] = useState("50");

  const fill = useCallback((v: MirrorView) => {
    setView(v);
    setChannel(v.channelId ?? "");
    setForum(v.roomRowId === null ? "" : String(v.roomRowId));
    setTags(Object.fromEntries(v.tagMap.map((p) => [p.discordTagId, p.tag])));
    setOn(v.enabled);
    setCarry(v.files.carry);
    setHourMb(String(v.files.hourMb));
    setAuthorHourMb(String(v.files.authorHourMb));
  }, []);
  const load = useCallback(() => {
    getJson<MirrorView>(URL_, { cache: "no-store" }).then((v) => { fill(v); setErr(null); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "could not load"));
  }, [fill]);
  useEffect(() => { load(); }, [load]);

  const save = useCallback(async (enabled: boolean) => {
    setBusy(true);
    try {
      const picked = view?.channels?.find((c) => c.id === channel);
      const tagMap = (picked?.tags ?? []).filter((t) => (tags[t.id] ?? "").trim()).map((t) => ({ discordTagId: t.id, tag: tags[t.id]!.trim() }));
      const res = await postJson(URL_, { enabled, channelId: channel || null, roomRowId: forum ? Number(forum) : null, tagMap,
        files: { carry, hourMb: Number(hourMb), authorHourMb: Number(authorHourMb) } }, "POST", { timeoutMs: 60_000 });
      const j = (await res.json().catch(() => ({}))) as { error?: string; words?: string; view?: MirrorView };
      note(j.error ?? j.words ?? (res.ok ? "Saved." : "Not saved."));
      if (j.view) fill(j.view); else load();
    } catch {
      note("The site did not answer in time. Reload the page to see where it stands.");
    } finally { setBusy(false); }
  }, [view, channel, forum, tags, carry, hourMb, authorHourMb, note, fill, load]);

  /** An admin removed that copy on Discord by hand: that one removal ends (a mod-log line). */
  const byHand = useCallback(async (id: number) => {
    setBusy(true);
    try {
      const res = await postJson(URL_, { removedByHand: id }, "POST", { timeoutMs: 30_000 });
      const j = (await res.json().catch(() => ({}))) as { error?: string; words?: string; view?: MirrorView };
      note(j.error ?? j.words ?? (res.ok ? "Done." : "Not saved."));
      if (j.view) setView(j.view); else load();
    } catch {
      note("The site did not answer in time. Reload the page to see where it stands.");
    } finally { setBusy(false); }
  }, [note, load]);

  if (err) return <section className={card} aria-label="Forum"><p className="text-sm text-red-300">Could not load the forum mirror: {err}</p></section>;
  if (!view) return <section className={card} aria-label="Forum"><p role="status" className="text-sm text-muted">Loading the forum mirror…</p></section>;
  const picked = view.channels?.find((c) => c.id === channel) ?? null;

  return (
    <section className={`${card} space-y-2`} aria-label="Forum" data-forum-mirror={view.enabled ? "on" : "off"}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={h2}>5. Forum</h2>
        <StateLabel tone={view.enabled ? "good" : "plain"}>{view.enabled ? "Mirroring" : "Off"}</StateLabel>
        {view.pausedAt && <StateLabel tone="warn">Paused {ago(view.pausedAt)}</StateLabel>}
        {view.bridgeUpdate && <StateLabel tone="warn">Bridge update needed</StateLabel>}
        <span className="mr-auto" />
      </div>
      {!view.available ? (
        <p className="text-xs text-amber-300">Set the bridge&apos;s address and key in the Bridge card first.</p>
      ) : (
        <>
          {view.relay && <p className="text-2xs text-muted" data-forum-relay={view.relay.state}>Bridge: {view.relay.words || view.relay.state}</p>}
          {view.carries && <p className="text-2xs text-muted" data-forum-carries={view.carries.features.join(" ")}>{carriesWords(view.carries)}</p>}
          {view.carries && view.carries.features.includes("emoji") && view.carries.emojiTable && !["ok", "unread"].includes(view.carries.emojiTable) && (
            <p className="text-2xs text-amber-300" role="status">Custom emoji are not shown: the bridge&apos;s emoji table changed ({view.carries.emojiTable}).</p>
          )}
          {view.reactionsStopped > 0 && (
            <p className="text-2xs text-muted">{view.reactionsStopped === 1 ? "1 reaction" : `${view.reactionsStopped} reactions`} not mirrored in 24h</p>
          )}
          <ul aria-label="Files from Discord">
            <li className="py-1.5">
              {/* A box, not a switch: like the mirror's own, it is kept by Save (the row rules' rule 3). */}
              <SettingRow layout="line" name="Copy files from Discord" labelFor="forum-mirror-carry" control={
                <input id="forum-mirror-carry" type="checkbox" className="size-4" checked={carry} onChange={(e) => setCarry(e.target.checked)} disabled={busy} />
              } />
            </li>
            <li className="border-t border-edge py-1.5">
              <SettingRow layout="line" name="MB an hour, all members" labelFor="forum-mirror-hour-mb" control={
                <input id="forum-mirror-hour-mb" className={boxClass("number")} inputMode="numeric" value={hourMb} onChange={(e) => setHourMb(e.target.value.replace(/\D/g, ""))} disabled={busy || !carry} />
              } />
            </li>
            <li className="border-t border-edge py-1.5">
              <SettingRow layout="line" name="MB an hour, one member" labelFor="forum-mirror-author-mb" control={
                <input id="forum-mirror-author-mb" className={boxClass("number")} inputMode="numeric" value={authorHourMb} onChange={(e) => setAuthorHourMb(e.target.value.replace(/\D/g, ""))} disabled={busy || !carry} />
              } />
            </li>
          </ul>
          <div className="space-y-1">
            {view.janitor && (
              <p className={`text-2xs ${view.janitor.warn ? "text-amber-300" : "text-muted"}`} role={view.janitor.warn ? "status" : undefined} data-forum-janitor>
                {view.janitor.text}
              </p>
            )}
            {view.files.removalsWaiting > 0 && (
              <p className="text-2xs text-amber-300" role="status">
                {view.files.removalsWaiting === 1 ? "1 removed file" : `${view.files.removalsWaiting} removed files`} still on this server
                {view.files.removalNotes.map((n) => <span key={n} className="block">{n}</span>)}
              </p>
            )}
            {view.files.byHand.length > 0 && (
              <div className="space-y-0.5 text-2xs text-amber-300" role="status">
                <h3 className={h3}>Delete by hand</h3>
                <ul className="list-disc pl-4">
                  {view.files.byHand.map((f) => <li key={f.mxc}><code className="break-all">{f.mxc}</code> — {f.reason}</li>)}
                </ul>
              </div>
            )}
          </div>
          {/* The pair and the tags in the guide's row shape: a name column, then the control (task 103). */}
          <ul aria-label="Pair">
            <li className="py-1.5">
              <SettingRow layout="line" name="Discord forum" labelFor="forum-mirror-channel" control={view.channels ? (
                <select id="forum-mirror-channel" className={boxClass("short")} value={channel} onChange={(e) => setChannel(e.target.value)} disabled={busy}>
                  <option value="">Pick a channel</option>
                  {view.channels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
                </select>
              ) : (
                <span className="text-xs text-amber-300">Could not list the forum channels: link the server in step 3.</span>
              )} />
            </li>
            <li className="border-t border-edge py-1.5">
              <SettingRow layout="line" name="Site forum" labelFor="forum-mirror-room" control={
                <select id="forum-mirror-room" className={boxClass("short")} value={forum} onChange={(e) => setForum(e.target.value)} disabled={busy}>
                  <option value="">Pick a forum</option>
                  {view.forums.map((f) => <option key={f.id} value={f.id} disabled={!f.ok}>{f.name}{f.why ? ` — ${f.why}` : ""}</option>)}
                </select>
              } />
            </li>
          </ul>
          {picked && picked.tags.length > 0 && (
            <div aria-label="Tags">
              <h3 className={h3}>Tags</h3>
              <ul className="mt-1">
              {picked.tags.map((t) => (
                <li key={t.id} className="border-t border-edge py-1.5 first:border-t-0">
                  <SettingRow layout="line" name={t.name} labelFor={`forum-mirror-tag-${t.id}`} control={
                    <input id={`forum-mirror-tag-${t.id}`} className={boxClass("short")} aria-label={`Site tag for the Discord tag ${t.name}`} placeholder="site tag (no #)" value={tags[t.id] ?? ""}
                      onChange={(e) => setTags((m) => ({ ...m, [t.id]: e.target.value }))} disabled={busy} />
                  } />
                </li>
              ))}
              </ul>
            </div>
          )}
          {/* The one consequence of switching it on, beside the switch (task 103). */}
          <p className="text-xs text-secondary" data-forum-public>Discord posts and their files become public on the site.</p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="mr-auto flex min-h-6 items-center gap-2 text-xs text-body">
              <input type="checkbox" className="size-4" checked={on} onChange={(e) => setOn(e.target.checked)} disabled={busy} />
              Mirror new posts both ways
            </label>
            <button type="button" className={btn} disabled={busy} onClick={() => load()}>Reload</button>
            <button type="button" className={btn} disabled={busy || (on && (!channel || !forum))} onClick={() => void save(on)}>{busy ? "Saving…" : "Save"}</button>
          </div>
          <p className="text-2xs text-muted" role="status">
            Last to Discord {view.lastToDiscord ? ago(view.lastToDiscord) : "never"} · last to the site {view.lastToSite ? ago(view.lastToSite) : "never"}
            {view.waiting > 0 ? ` · ${view.waiting} waiting` : ""}
          </p>
          {view.removalsWaiting > 0 && (
            <p className="text-2xs text-amber-300" role="status" data-forum-removals>
              {view.removalsWaiting} {view.removalsWaiting === 1 ? "removal" : "removals"} waiting{view.removalsRefused > 0 ? ` · ${view.removalsRefused} need you` : ""}
            </p>
          )}
          {view.removals.length > 0 && (
            <div className="space-y-1" aria-label="Removals that need you">
              <h3 className={h3}>Removals that need you</h3>
              <ul className="divide-y divide-edge">
                {view.removals.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-start gap-2 py-1 text-2xs text-body-dim" data-forum-removal={r.id}>
                    <span className="min-w-0 flex-1 basis-60">
                      {r.sentAt ? <span className="text-muted">Sent {ago(r.sentAt)} · </span> : null}
                      {r.reason}{" "}
                      {r.link ? <a className="underline" href={r.link} target="_blank" rel="noreferrer noopener">Open on Discord</a> : null}
                    </span>
                    <button type="button" className={btn} disabled={busy} onClick={() => void byHand(r.id)}>Removed by hand</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {/* A log that only grows: behind one control that opens it (task 103). */}
          {view.problems.length > 0 && (
            <div aria-label="Not mirrored">
              <Fold id="discord.forum.problems" summary={`Not mirrored (${view.problems.length})`}>
              <ul className="divide-y divide-edge">
                {view.problems.map((p, i) => (
                  <li key={i} className="py-1 text-2xs text-body-dim">
                    <span className="text-muted">{ago(p.at)} · {p.what} {p.side}{p.title ? ` (“${p.title}”)` : ""}: </span>{p.reason}
                  </li>
                ))}
              </ul>
              </Fold>
            </div>
          )}
        </>
      )}
    </section>
  );
}
