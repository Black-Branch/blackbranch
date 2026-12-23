"use client";

// Admin Panel → Platforms → Twitch, the "Bot account" row: the Twitch account the bot reads and writes
// chat as. Connect goes to Twitch and comes back to this place (/api/admin/twitch-bot starts it, the
// link callback ends it, `?bot=` says how); the account's name is Twitch's own. Connect runs on
// the saved Twitch app: without one there is nothing here, or Disconnect alone while an account is held.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson, postJsonOrThrow } from "@/app/lib/http";
import type { TwitchBotStatus } from "@/app/lib/twitchBot";
import { StateLabel } from "@/app/components/SettingRows";
import { Card } from "@/app/components/chrome";
import { btn } from "./parts";

const FAILED: Readonly<Record<string, string>> = {
  cancelled: "Canceled", session: "Signed out", permission: "Permission missing", channel: "That is the channel's account", failed: "Not connected",
};

/** How the last Connect ended, from the address. */
function returned(): string | null {
  return typeof window === "undefined" ? null : FAILED[new URLSearchParams(window.location.search).get("bot") ?? ""] ?? null;
}

export function TwitchBotConnect({ note, reload }: { note: (m: string) => void; /** The settings view: read again with it, so a saved app shows the row. */ reload: unknown }) {
  const [view, setView] = useState<TwitchBotStatus | null>(null);
  const [failed, setFailed] = useState(returned);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => getJson<TwitchBotStatus>("/api/admin/twitch-bot").then(setView, () => {}), []);
  useEffect(() => { void load(); }, [load, reload]);
  // Said once: a reload or a copied address does not say it again.
  useEffect(() => {
    const u = new URL(window.location.href);
    if (!u.searchParams.has("bot")) return;
    u.searchParams.delete("bot");
    window.history.replaceState(window.history.state, "", u);
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      const { authorizationUrl } = await postJsonOrThrow<{ authorizationUrl: string }>("/api/admin/twitch-bot");
      window.location.assign(authorizationUrl);
    } catch { note("Twitch: not connected"); setBusy(false); }
  };
  const disconnect = async () => {
    setBusy(true);
    try {
      const res = await postJson("/api/admin/twitch-bot", undefined, "DELETE");
      if (!res.ok) note(`Twitch: ${res.status}`);
      setFailed(null);
      await load();
    } catch { note("Twitch: no answer"); }
    finally { setBusy(false); }
  };

  if (!view || (!view.app && view.state === "none")) return null;
  return (
    <Card title="Bot account" data-twitch-bot={view.state}>
      <div className="flex flex-wrap items-center gap-2">
        {view.state !== "none" && <span className="min-w-0 break-words text-sm text-body">{view.name}</span>}
        {view.state === "connected" && <StateLabel tone="good">Connected</StateLabel>}
        {view.state === "refused" && <StateLabel tone="warn">Disconnected</StateLabel>}
        {failed && <StateLabel tone="warn">{failed}</StateLabel>}
        <span className="ml-auto flex flex-wrap gap-2">
          {view.state === "none" && <button type="button" className={btn} disabled={busy} onClick={() => void connect()}>Connect</button>}
          {view.app && view.state === "refused" && <button type="button" className={btn} disabled={busy} onClick={() => void connect()}>Reconnect Twitch</button>}
          {view.state !== "none" && <button type="button" className={btn} disabled={busy} onClick={() => void disconnect()}>Disconnect</button>}
        </span>
      </div>
    </Card>
  );
}
