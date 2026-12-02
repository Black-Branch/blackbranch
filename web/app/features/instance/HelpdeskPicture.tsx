"use client";

// Admin Panel → AI → Help Desk: the picture the help desk shows beside its answers. It is the bot
// account's own avatar (the public avatar route, /api/avatar/public/bot); an install whose bot has
// none shows the site icon instead (the icon folder's icon-192.png, install key site.iconSet), so a
// fresh install never shows a broken image. Changing it is changing one of those two pictures —
// no setting of its own.

import { useImgFallback } from "@/app/lib/useImgFallback";
import { siteIcon } from "@/app/lib/siteIcons";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { SettingRow, StateLabel } from "@/app/components/SettingRows";
import { card } from "./parts";
import { currentValue } from "./keyRowText";

const BOT_PICTURE = "/api/avatar/public/bot";

/** The bot account from the settings view (bot.matrixId), or null when none is set. */
export function botMatrixId(view: Pick<InstanceView, "keys">): string | null {
  const k = view.keys.find((x) => x.key === "bot.matrixId");
  const v = k ? currentValue(k) : null;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export default function HelpdeskPicture({ botId }: {
  /** The bot account (setting bot.matrixId), or null while none is set. */
  botId: string | null;
}) {
  // The bot account answered with no picture (or there is no bot account): the site icon shows.
  // useImgFallback also catches a 404 that landed before React listened (a server-rendered page).
  const { ok: botOk, ref: botRef, onError: onBotError } = useImgFallback(botId);
  const fallback = !botId || !botOk;
  const src = fallback ? siteIcon("icon-192.png") : BOT_PICTURE;
  return (
    <section className={card} aria-label="Help desk picture" data-helpdesk-picture={fallback ? "site-icon" : "bot"}>
      {/* The picture and whose it is, as a value (task 103: how to change it is the wiki's). */}
      <SettingRow layout="line" name="Picture" title control={
        <>
          <img
            // keyed: the site icon is a fresh element, never the failed bot picture re-pointed
            key={fallback ? "site-icon" : "bot"}
            src={src} alt="" className="size-10 shrink-0 rounded-full object-cover bg-surface-2"
            ref={fallback ? undefined : botRef} onError={fallback ? undefined : onBotError}
          />
          <StateLabel>{fallback ? "Site icon" : "Bot account's picture"}</StateLabel>
          {botId && <span className="min-w-0 font-mono text-xs text-body-dim break-all" data-helpdesk-bot>{botId}</span>}
        </>
      } />
    </section>
  );
}
