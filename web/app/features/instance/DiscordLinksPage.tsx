"use client";

// Admin Panel › Site › Discord: the Discord bridge's state, then the steps — the bot (DiscordBotStep),
// the import (DiscordImportStep), the Discord server the community is linked to, and the Links table
// (each room ↔ its Discord channel, with what the bridge itself holds). Linking goes through the
// bridge's own API (app/lib/community/discordAdmin.ts); a press can take a minute when the server
// first has to seat the bridge's bot.
//
// Every route behind this checks is_admin itself; this component being admin-only is not the guard.

import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { DiscordRoomView, DiscordView } from "@/app/lib/community/discordAdmin";
import type { BotView } from "@/app/lib/community/discordImportAdmin";
import type { SetupPage } from "@/app/lib/setup/setupPages";
import { Card } from "@/app/components/chrome";
import { ago, btn, h2, input } from "./parts";
import { SettingRow, StateLabel } from "@/app/components/SettingRows";
import DiscordBotStep from "./DiscordBotStep";
import DiscordImportStep from "./DiscordImportStep";
import DiscordForumCard from "./DiscordForumCard";

const LONG_MS = 120_000;
const STATE_WORDS = { on: "on", off: "off", waiting: "waiting" } as const;
const STATE_DOT = { on: "bg-green-400", off: "bg-surface-4", waiting: "bg-amber-400" } as const;

/** The bridge's own word on a room's link. */
function linkStatus(r: DiscordRoomView): { words: string; tone: "good" | "warn" | "plain" } {
  if (r.bridged) return { words: "Linked", tone: "good" };
  if (r.channelId) return { words: "Waiting for the bridge", tone: "warn" };
  if (r.see !== "everyone" || r.post !== "everyone") return { words: "Not open to everyone", tone: "plain" };
  if (!r.made) return { words: "Not made yet", tone: "plain" };
  return { words: "Not linked", tone: "plain" };
}

export default function DiscordLinksPage({ note, guide }: { note: (m: string) => void; guide: SetupPage | null }) {
  const [view, setView] = useState<DiscordView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [guild, setGuild] = useState("");
  const [channels, setChannels] = useState<Record<number, string>>({});
  const [bot, setBot] = useState<BotView | null>(null);
  const [botKey, setBotKey] = useState(0);

  const load = useCallback(() => {
    getJson<DiscordView>("/api/admin/community/discord", { cache: "no-store" })
      .then((v) => { setView(v); setErr(null); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "could not load"));
  }, []);
  useEffect(() => { load(); }, [load]);
  // A link the bridge holds that the panel's row does not name yet (made outside the panel): recorded
  // once, by the same refresh "Check again" makes.
  const recording = useRef(false);
  useEffect(() => {
    if (!view || recording.current || !view.canCall || view.unrecorded < 1) return;
    recording.current = true;
    postJson("/api/admin/community/discord/refresh", undefined, "POST", { timeoutMs: LONG_MS })
      .then((res) => res.json().catch(() => ({})))
      .then((j: { words?: string; error?: string }) => { if (j.words || j.error) note(j.words ?? j.error ?? ""); })
      .catch(() => {})
      .finally(load);
  }, [view, load, note]);

  const act = useCallback(async (key: string, url: string, method: "POST" | "DELETE", body?: unknown) => {
    setBusy(key);
    try {
      const res = await postJson(url, body, method, { timeoutMs: LONG_MS });
      const j = (await res.json().catch(() => ({}))) as { error?: string; words?: string };
      note(j.error ?? j.words ?? (res.ok ? "Done." : "Not done."));
      return res.ok;
    } catch {
      note("The site did not answer in time. Reload the page to see where it stands.");
      return false;
    } finally {
      setBusy(null);
      load();
    }
  }, [load, note]);

  if (err) return <p className="text-sm text-red-300">Could not load the Discord links: {err}</p>;
  if (!view) return <p role="status" className="text-sm text-muted">Loading the Discord links…</p>;
  const ready = view.bridge.state === "on" && view.canCall;
  const rooms = view.rooms.filter((r) => !r.archived);

  return (
    <>
      {/* The bridge's and the links' title lines are the cards' own: a state dot or labels sit
          beside the title, or the line wraps under a narrow window. */}
      <Card aria-label="Discord bridge" data-discord-bridge={view.bridge.state}><div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span aria-hidden className={`size-2 rounded-full ${STATE_DOT[view.bridge.state]}`} />
          <h2 className={h2}>Discord bridge: {STATE_WORDS[view.bridge.state]}</h2>
          {!view.canCall && <StateLabel tone="warn">Not reachable</StateLabel>}
        </div>
        <p className="text-xs text-secondary">{view.bridge.words}</p>
        {/* What to do, true on every install: the controls below stay disabled until a bridge answers. */}
        {!view.canCall && (
          <p className="text-xs text-amber-300">A bridge on another machine: set its address and key in the Bridge card below.</p>
        )}
      </div></Card>

      {view.remote ? (
        <Card aria-label="Bridge on another machine" data-discord-remote="">
          <SettingRow layout="line" title name="1–2. The bot and the import" state={<StateLabel>On the bridge&apos;s machine</StateLabel>} />
        </Card>
      ) : (
        <>
          <DiscordBotStep key={botKey} note={note} onBot={setBot} guide={guide} />
          <DiscordImportStep bot={bot} note={note} onImported={() => { setBotKey((k) => k + 1); load(); }} />
        </>
      )}

      <Card title="3. Link the Discord server" aria-label="Discord server">
        {view.guildId ? (
          <SettingRow layout="line" name={<span className="font-mono">{view.guildId}</span>} state={<StateLabel tone="good">Linked</StateLabel>} control={
            <button type="button" className={btn} disabled={!ready || !!busy}
              onClick={() => {
                if (window.confirm("Unlink the Discord server? Every room is unlinked, and the bridge's bot LEAVES the Discord server: to link anything again, add the bot to the server again.")) {
                  void act("server", "/api/admin/community/discord/server", "DELETE");
                }
              }}>{busy === "server" ? "Unlinking…" : "Unlink the server"}</button>
          } />
        ) : (
          <>
            <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
              e.preventDefault();
              void act("server", "/api/admin/community/discord/server", "POST", { guildId: guild.trim() }).then((ok) => { if (ok) setGuild(""); });
            }}>
              <input className={input} inputMode="numeric" aria-label="Discord server ID" placeholder="Discord server ID" value={guild}
                onChange={(e) => setGuild(e.target.value)} disabled={!ready || !!busy} />
              <button type="submit" className={btn} disabled={!ready || !!busy || !guild.trim()}>{busy === "server" ? "Linking… (up to a minute)" : "Link the server"}</button>
            </form>
          </>
        )}
      </Card>

      <Card title="4. Links" aria-label="Links" action={<>
        {/* Unknown: the table then shows only what this site asked for, and Check again reads it. */}
        {!view.linksKnown && view.canCall && view.bridge.state !== "off"
          ? <span role="status" className="inline-flex"><StateLabel tone="warn">Not read from the bridge</StateLabel></span>
          : <span className="text-2xs text-muted">Read from the bridge {ago(view.linksAt)}</span>}
        <button type="button" className={btn} disabled={!ready || !!busy} onClick={() => void act("refresh", "/api/admin/community/discord/refresh", "POST")}>Check again</button>
      </>}>
        <div className="space-y-2">
        {view.restricted.length > 0 && (
          <p role="status" className="text-xs text-amber-300" data-discord-restricted>
            {view.restricted.map((n) => `#${n}`).join(", ")}: linked on the bridge, not open to everyone. Open {view.restricted.length === 1 ? "it" : "them"} to everyone in Community, or unlink {view.restricted.length === 1 ? "it" : "them"} on the bridge.
          </p>
        )}
        {!rooms.length && <p className="text-xs text-muted">No rooms yet</p>}
        <ul className="divide-y divide-edge">
          {rooms.map((r) => {
            const st = linkStatus(r);
            const linkable = ready && !!view.guildId && r.see === "everyone" && r.post === "everyone" && r.made;
            // A room imported from Discord offers its own channel.
            const value = channels[r.id] ?? r.importedFrom ?? "";
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2" data-link-room={r.name}>
                <span className="min-w-0 basis-28 grow truncate text-xs font-medium text-body">#{r.name}</span>
                {/* The same state label as the server's row above (task 105): one look per word. */}
                <StateLabel tone={st.tone}>{st.words}</StateLabel>
                {r.channelId ? (
                  <>
                    <span className="min-w-0 basis-full text-2xs text-muted sm:basis-auto">Channel <span className="font-mono break-all">{r.channelId}</span></span>
                    {!r.bridged && <button type="button" className={btn} disabled={!ready || !!busy}
                      onClick={() => void act(`room${r.id}`, "/api/admin/community/discord/links", "POST", { roomId: r.id, channelId: r.channelId })}>
                      {busy === `room${r.id}` ? "Linking…" : "Try again"}</button>}
                    <button type="button" className={btn} disabled={!view.canCall || !!busy}
                      onClick={() => void act(`un${r.id}`, "/api/admin/community/discord/links", "DELETE", { roomId: r.id })}>
                      {busy === `un${r.id}` ? "Unlinking…" : "Unlink"}</button>
                  </>
                ) : linkable && (
                  <form className="flex basis-full flex-wrap items-center gap-2" onSubmit={(e) => {
                    e.preventDefault();
                    void act(`room${r.id}`, "/api/admin/community/discord/links", "POST", { roomId: r.id, channelId: value.trim() })
                      .then((ok) => { if (ok) setChannels((c) => ({ ...c, [r.id]: "" })); });
                  }}>
                    <input className={input} inputMode="numeric" aria-label={`Discord channel ID for #${r.name}`} placeholder="Discord channel ID" value={value}
                      onChange={(e) => setChannels((c) => ({ ...c, [r.id]: e.target.value }))} disabled={!!busy} />
                    <button type="submit" className={btn} disabled={!!busy || !value.trim()}>{busy === `room${r.id}` ? "Linking… (up to a minute)" : "Link"}</button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      </div></Card>

      <DiscordForumCard note={note} />
    </>
  );
}
