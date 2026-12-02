import type { MetadataRoute } from "next";
import { installValue } from "@/app/lib/installValues";
import { siteName } from "@/app/lib/siteName";
import { siteIcon } from "@/app/lib/siteIcons";
import { MANIFEST_SHORTCUTS } from "@/app/lib/plugins/site";
import { statusBarColour, PAGE_DEFAULTS } from "@/app/lib/panelColours";

// The install prompt's manifest (/manifest.webmanifest), generated from the install keys so it
// names this install's site and stream. Request time: every value is this install's (nothing is
// prerendered).
export const dynamic = "force-dynamic";

export default function manifest(): MetadataRoute.Manifest {
  const name = siteName();
  return {
    id: "/",
    name,
    short_name: installValue("site.shortName") || name,
    description: installValue("site.description") || `${name} — a live stream and its community.`,
    start_url: "/",
    display: "standalone",
    // The untouched theme. The splash is the page's colour; the bars, until the page's own
    // theme-color takes over, are the top bar's — the installed app opens edge to edge.
    background_color: PAGE_DEFAULTS.bgEnd,
    theme_color: statusBarColour({ ...PAGE_DEFAULTS, bgDir: "glow", barAlpha: 1, edge: true }) ?? PAGE_DEFAULTS.bgStart,
    // An install's plugin may add long-press shortcuts (app/lib/plugins/site.ts); none without one.
    ...(MANIFEST_SHORTCUTS.length ? { shortcuts: MANIFEST_SHORTCUTS } : {}),
    icons: [
      { src: siteIcon("icon-192.png"), sizes: "192x192", type: "image/png" },
      { src: siteIcon("icon-512.png"), sizes: "512x512", type: "image/png" },
      { src: siteIcon("icon-maskable-512.png"), sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
