import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { siteIcon, type SiteIconFile } from "./siteIcons.ts";
import { PAGE_DEFAULTS } from "./panelColours.ts";
import type { ChatAppIcon } from "./chatApp.ts";

// The chat app's icons (chatApp.ts): this install's own icon with a chat bubble on its lower right,
// so the two apps sit side by side and read apart at a glance — the same mark, one of them talking.
// Drawn when asked, from the files the site already serves (site.iconSet), so a new site icon
// gives a new chat icon at the next fetch and an install has nothing extra to supply.
//
// The maskable one keeps the bubble inside the safe circle (the middle 80%) a launcher may crop
// to; the others put it in the corner, where it reads at taskbar size.

type Spec = { size: number; from: SiteIconFile; maskable: boolean };
const SPECS: Record<ChatAppIcon, Spec> = {
  "192": { size: 192, from: "icon-192.png", maskable: false },
  "512": { size: 512, from: "icon-512.png", maskable: false },
  maskable: { size: 512, from: "icon-maskable-512.png", maskable: true },
  apple: { size: 180, from: "apple-touch-icon.png", maskable: false },
};

// The bubble: the site's accent, ringed in the page's own dark so it stands off any icon.
const BUBBLE = "#99c1f1";
const RING = PAGE_DEFAULTS.bgEnd;

/** The site's icon file as a data URL; the product's own set if the install's folder lacks it;
 *  null when neither is on disk (the bubble is then drawn on the page colour alone). */
async function iconData(file: SiteIconFile): Promise<string | null> {
  for (const path of [siteIcon(file), siteIcon(file, "")]) {
    try {
      const bytes = await readFile(join(process.cwd(), "public", path));
      return `data:image/png;base64,${bytes.toString("base64")}`;
    } catch { /* the next place */ }
  }
  return null;
}

/** One of the chat app's icons, as a PNG response. */
export async function chatAppIconResponse(kind: ChatAppIcon): Promise<Response> {
  const { size, from, maskable } = SPECS[kind];
  const src = await iconData(from);
  // Corner bubble: centre at 74%, radius 24% of the side. Maskable: centre at 66%, radius 16%,
  // whose far edge sits 0.386 of the side from the middle — inside the 0.4 safe circle.
  const r = Math.round(size * (maskable ? 0.16 : 0.24));
  const c = Math.round(size * (maskable ? 0.66 : 0.74));
  const ring = Math.max(2, Math.round(size * 0.03));
  const glyph = Math.round(r * 1.15);
  return new ImageResponse(
    (
      <div style={{ width: size, height: size, display: "flex", position: "relative", background: src ? "transparent" : RING }}>
        {src ? <img src={src} width={size} height={size} alt="" style={{ position: "absolute", left: 0, top: 0 }} /> : null}
        <div
          style={{
            position: "absolute", left: c - r, top: c - r, width: r * 2, height: r * 2, borderRadius: r,
            background: BUBBLE, border: `${ring}px solid ${RING}`, display: "flex", alignItems: "center", justifyContent: "center",
          }}
        >
          <svg width={glyph} height={glyph} viewBox="0 0 24 24">
            <path fill={RING} d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
            <circle cx="8" cy="10.5" r="1.5" fill={BUBBLE} />
            <circle cx="12" cy="10.5" r="1.5" fill={BUBBLE} />
            <circle cx="16" cy="10.5" r="1.5" fill={BUBBLE} />
          </svg>
        </div>
      </div>
    ),
    // A day: an install fetches it when it installs and now and then after; a new site icon
    // reaches the chat app within the day.
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
