"use client";

// Admin Panel › Site › Discord, step 1: the bot. The streamer makes a Discord application of this
// install's own, switches on its privileged intents, pastes its bot token here (the server writes it
// into its settings file; the site keeps no copy), then adds the bot to the Discord server with the
// link built from the application. Every route behind this checks is_admin itself.

import { SECRET_BOX, StateLabel } from "@/app/components/SettingRows";
import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { BotView } from "@/app/lib/community/discordImportAdmin";
import type { SetupPage } from "@/app/lib/setup/setupPages";
import SetupStepGuide, { GuideLink } from "@/app/components/SetupStepGuide";
import { Card } from "@/app/components/chrome";
import { btn, chip, input } from "./parts";

const LONG_MS = 120_000;

/** `guide`: the Discord setup list (config/setup-core.mjs `discord`) as the settings view computes
 *  it — the steps on Discord's side, in the same words as the public docs' Discord page. */
export default function DiscordBotStep({ note, onBot, guide }: { note: (m: string) => void; onBot: (v: BotView | null) => void; guide: SetupPage | null }) {
  const [view, setView] = useState<BotView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"token" | "check" | null>(null);

  const load = useCallback(() => {
    getJson<BotView>("/api/admin/community/discord/bot", { cache: "no-store" })
      .then((v) => { setView(v); onBot(v); setErr(null); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "could not load"));
  }, [onBot]);
  useEffect(() => { load(); }, [load]);

  const send = useCallback(async (what: "token" | "check") => {
    setBusy(what);
    try {
      const res = what === "token"
        ? await postJson("/api/admin/community/discord/bot", { token: token.trim() }, "POST", { timeoutMs: LONG_MS })
        : await postJson("/api/admin/community/discord/bot/check", undefined, "POST", { timeoutMs: LONG_MS });
      const j = (await res.json().catch(() => ({}))) as { error?: string; words?: string };
      note(j.error ?? j.words ?? (res.ok ? "Done." : "Not done."));
      if (res.ok && what === "token") setToken("");
    } catch {
      note("The site did not answer in time. Reload the page to see where it stands.");
    } finally {
      setBusy(null);
      load();
    }
  }, [load, note, token]);

  if (err) return <p className="text-sm text-red-300">Could not load the Discord bot: {err}</p>;
  const bot = view?.bot ?? null;
  const missing = bot?.ok ? [!bot.intents.members && "Server Members", !bot.intents.content && "Message Content"].filter(Boolean) : [];

  return (
    <Card title="1. The bot" aria-label="Discord bot" data-discord-bot={bot ? (bot.ok ? "ok" : "refused") : "none"}>
      <div className="space-y-2">
        {guide ? (
          <>
            <GuideLink page={guide} />
            <ol className="space-y-3" aria-label="On Discord's side">
              {guide.steps.map((s) => <li key={s.id} className="border-t border-edge pt-3 first:border-t-0 first:pt-0"><SetupStepGuide step={s} /></li>)}
            </ol>
          </>
        ) :<p role="status" className="text-xs text-muted">Loading the steps…</p>}
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void send("token"); }}>
          <input className={input} {...SECRET_BOX} name="discord-bot-token" aria-label="Discord bot token" placeholder="Bot token"
            value={token} onChange={(e) => setToken(e.target.value)} disabled={!!busy || !view?.canCall} />
          <button type="submit" className={btn} disabled={!!busy || !token.trim() || !view?.canCall}>{busy === "token" ? "Saving…" : "Save the token"}</button>
        </form>
        {/* Only the bundle's server keeps a bot token: elsewhere the box is off and says so in a word (task 103). */}
        {view && !view.canCall && <StateLabel>Bundle install only</StateLabel>}
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto min-w-0 text-xs text-body" role="status">
            {!bot ? "No bot yet"
              : bot.ok ? <>Discord lets the bot in{bot.name ? <>: <span className="font-medium break-all">{bot.name}</span></> : null}. It is in {bot.guilds.length} Discord server{bot.guilds.length === 1 ? "" : "s"}.</>
              : <span className="text-red-300">Discord did not let the bot in: {bot.error}{bot.status ? ` (${bot.status})` : ""}.</span>}
          </p>
          <button type="button" className={btn} disabled={!!busy || !view?.canCall} onClick={() => void send("check")}>{busy === "check" ? "Checking…" : "Check again"}</button>
        </div>
        {missing.length > 0 && (
          <p className="text-xs text-amber-300" data-intents-missing>Switch on {missing.join(" and ")} Intent on the application&apos;s Bot page.</p>
        )}
        {bot?.ok && (
          bot.invite ? (
            // The step is the link itself (task 103): Discord's page says what to pick.
            <p><a className={`${btn} inline-flex items-center`} href={bot.invite} target="_blank" rel="noopener noreferrer" data-bot-invite>Add the bot ↗</a></p>
          ) : <p className="text-xs text-amber-300">The bridge did not give its add-the-bot link. Run sudo blackbranch logs ooye on the server.</p>
        )}
        {bot?.ok && bot.guilds.length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label="The bot's Discord servers">
            {bot.guilds.map((g) => <li key={g.id} className={`${chip} text-body`}>{g.name || g.id}</li>)}
          </ul>
        )}
      </div>
    </Card>
  );
}
