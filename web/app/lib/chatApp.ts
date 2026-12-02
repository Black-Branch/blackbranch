import type { MetadataRoute } from "next";
import { installValue } from "./installValues.ts";
import { siteName } from "./siteName.ts";
import { statusBarColour, PAGE_DEFAULTS } from "./panelColours.ts";

// The pop-out chat window (/chat) as an app of its own: installed from /chat, it launches straight
// into the chat window with its own name and icon, beside the site's app (app/manifest.ts) rather
// than instead of it. A browser tells two apps on one origin apart by the manifest's `id`, so this
// one is "/chat" where the site's is "/".
//
// Its scope is "/chat", nested inside the site's "/": a scope is a plain prefix of the path, and
// nothing else on the site starts with "/chat" (the chat's APIs are /api/chat/…, its OBS source
// /overlay/chat, sign-in /api/auth/…), so the chat app holds the one page and nothing else. A
// link out of it (to the site) leaves the chat app; the site's own app keeps every page it had.
// The service worker is the site's one worker (/sw.js, scope "/"): it serves both, and a tap on a
// notification never sends the chat window anywhere (sw.js, CHAT_APP_SCOPE).
//
// Every value is this install's: the name is "<site name> Chat", the icons are the site's own
// with a chat mark on them (app/lib/chatAppIcon.tsx). No literal belongs to any one install.

/** The chat app's scope, start page and identity — also its one page. sw.js restates it.
 *  @test-only outside this file: the worker cannot import it, so swPush.test.ts drives sw.js with it. */
export const CHAT_APP_SCOPE = "/chat";
/** The chat app's manifest, linked from /chat only (app/chat/page.tsx). */
export const CHAT_APP_MANIFEST = "/chat/app.webmanifest";

/** The icons the chat app is drawn in (app/lib/chatAppIcon.tsx draws each).
 *  @test-only as a list: the route checks a name with isChatAppIcon; chatApp.test.ts draws every one. */
export const CHAT_APP_ICONS = ["192", "512", "maskable", "apple"] as const;
export type ChatAppIcon = (typeof CHAT_APP_ICONS)[number];
export const chatAppIconUrl = (kind: ChatAppIcon): string => `${CHAT_APP_SCOPE}/app-icon/${kind}`;
export const isChatAppIcon = (v: string): v is ChatAppIcon => (CHAT_APP_ICONS as readonly string[]).includes(v);

/** The installed chat app's name: the site's name and "Chat". */
export function chatAppName(): string {
  return `${siteName()} Chat`;
}

/** The short name under the icon: the site's short name (or its name) and "Chat". */
function chatAppShortName(): string {
  return `${installValue("site.shortName") || siteName()} Chat`;
}

export function chatAppManifest(): MetadataRoute.Manifest {
  return {
    id: CHAT_APP_SCOPE,
    name: chatAppName(),
    short_name: chatAppShortName(),
    description: `The chat window of ${siteName()}, on its own.`,
    start_url: CHAT_APP_SCOPE,
    scope: CHAT_APP_SCOPE,
    display: "standalone",
    // The site app's colours: the splash is the page's colour, the bars the top bar's.
    background_color: PAGE_DEFAULTS.bgEnd,
    theme_color: statusBarColour({ ...PAGE_DEFAULTS, bgDir: "glow", barAlpha: 1, edge: true }) ?? PAGE_DEFAULTS.bgStart,
    icons: [
      { src: chatAppIconUrl("192"), sizes: "192x192", type: "image/png" },
      { src: chatAppIconUrl("512"), sizes: "512x512", type: "image/png" },
      { src: chatAppIconUrl("maskable"), sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
