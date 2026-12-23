import { normalizePlatform } from "@/app/lib/nativePlatform";
// Brand glyphs for chat platforms — single source for anywhere a platform needs
// an icon. The COLORS live in lib/platformColors.ts (core needs them too); they
// are re-exported here so existing component-side imports are unchanged.

export { PLATFORM_COLORS } from "@/app/lib/platformColors";
import { platformColorVar } from "@/app/lib/platformColors";
import { NAME_CORNER, nameCornerInline } from "./nameCornerMark";

/** A platform's mark BESIDE A PERSON'S NAME — the one form for every surface that says "this line came
 *  from Discord" (the Community rows and reply quotes, the member list, the member card, forum and
 *  thread rows). Drawn as live chat draws Twitch/YouTube/Kick: the platform's colour (following the
 *  Platform colours setting), centred on the line, 0.85em of the name's size. In a flex row it is
 *  one more member of the name group (self-centred like a badge); inline it centres on the text.
 *  `fontSize` sets the em it is measured in when it stands outside the name's own element.
 *
 *  `corner`: a MESSAGE's name (a Community row, a forum post or reply) — the mark takes the pronoun
 *  symbol's size and place instead, small and raised in the name's upper-right corner
 *  (nameCornerMark.ts, the one rule; k 2026-11-17: "a tad smaller and raised, similar to how gender
 *  icons look in size and spacing"). It is lifted by `position: relative` from the baseline, not by
 *  `vertical-align`, so the same box sits right inline after the name's text AND as a baseline-aligned
 *  item of a flex row (where vertical-align does nothing): its baseline is the icon's bottom edge. */
export function NameMark({ platform, className, fontSize, corner }: { platform: string; className?: string; fontSize?: string; corner?: boolean }) {
  if (corner) {
    return (
      <span data-name-mark={platform} data-corner="" className={`shrink-0 ${className ?? ""}`}
        style={{ ...nameCornerInline, verticalAlign: "baseline", position: "relative", top: `calc(-1 * ${NAME_CORNER.lift})`, alignSelf: "baseline",
          color: platformColorVar(platform), ...(fontSize ? { fontSize } : {}) }}>
        <PlatformIcon platform={platform} size={NAME_CORNER.size} />
      </span>
    );
  }
  return (
    <span data-name-mark={platform} className={`shrink-0 self-center ${className ?? ""}`}
      style={{ color: platformColorVar(platform), display: "inline-flex", verticalAlign: "middle", lineHeight: 0, ...(fontSize ? { fontSize } : {}) }}>
      <PlatformIcon platform={platform} size="0.85em" />
    </span>
  );
}


const PATHS: Record<string, string> = {
  twitch:
    "M4 2 2 6v14h5v3h3l3-3h4l5-5V2H4Zm14 11-3 3h-4l-3 3v-3H5V4h13v9ZM13 7h2v5h-2V7ZM8 7h2v5H8V7Z",
  youtube:
    "M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.6 31.6 0 0 0 0 12a31.6 31.6 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.6 31.6 0 0 0 24 12a31.6 31.6 0 0 0-.5-5.8ZM9.6 15.6V8.4L15.8 12l-6.2 3.6Z",
  kick:
    "M4 2h6v5h2V5h2V2h6v7h-2v2h-2v2h2v2h2v7h-6v-3h-2v-2h-2v5H4V2Z",
  tiktok:
    "M19.6 7.3a5.7 5.7 0 0 1-3.4-1.1 5.7 5.7 0 0 1-2.1-3.5h-3.7v13a2.9 2.9 0 1 1-2.9-2.9c.3 0 .6 0 .9.1V9.1a6.6 6.6 0 0 0-.9-.1 6.6 6.6 0 1 0 6.6 6.6v-5.7a9.3 9.3 0 0 0 5.5 1.8V7.3Z",
  // The Discord symbol (its current "Clyde" geometry, as the Simple Icons set draws it: CC0), inside the viewBox
  // (x 0..24, y 2.85..21.15 — the full width, as YouTube's is). The hand-drawn path before ran to x 25.9 in a
  // 24-wide box, so its right side was cut off (task 70, round 5).
  discord:
    "M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.865-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z",
  // streamplace uses the official full-color mark (public/streamplace.svg),
  // rendered below — it is not a single currentColor path like the others.
  native:
    "M6 3h4v14h8v4H6V3Z",
  // Not a platform — the featured-streamer source in the player bar. Two people,
  // which is what "community" means here: someone else's stream, hosted by us.
  community:
    "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm0 1.6c-3 0-6 1.5-6 3.4V20h12v-4c0-1.9-3-3.4-6-3.4Zm7.5-1.6a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm.5 1.6c-.6 0-1.2.1-1.7.2 1.3.9 2.2 2 2.2 3.2v4h4v-3.6c0-1.8-2.6-3.8-4.5-3.8Z",
  // Donation sources — simple monochrome approximations (swap for official SVGs
  // anytime). Ko-fi = mug, Patreon = bar+circle, Streamlabs = rounded square+smile.
  kofi:
    "M4 5h11v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V5Zm11 2v4h1.5a2 2 0 0 0 0-4H15Z",
  patreon:
    "M2 3h3.2v18H2V3Zm12.4 0a6.4 6.4 0 1 0 0 12.8 6.4 6.4 0 0 0 0-12.8Z",
  streamlabs:
    "M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Zm2.5 9a3.5 3.5 0 0 0 7 0h-7Z",
  // Element (the Matrix client) — a circle with the four-bar pinwheel cut out
  // (an approximation like the donation marks; swap for the official SVG anytime).
  element:
    "M12 1a11 11 0 1 0 0 22 11 11 0 0 0 0-22ZM6.25 7h5.5a1.25 1.25 0 0 1 0 2.5h-5.5a1.25 1.25 0 0 1 0-2.5Zm9.5-1.5a1.25 1.25 0 0 1 1.25 1.25v5.5a1.25 1.25 0 0 1-2.5 0v-5.5a1.25 1.25 0 0 1 1.25-1.25Zm-3.5 9h5.5a1.25 1.25 0 0 1 0 2.5h-5.5a1.25 1.25 0 0 1 0-2.5ZM8.25 10.5a1.25 1.25 0 0 1 1.25 1.25v5.5a1.25 1.25 0 0 1-2.5 0v-5.5a1.25 1.25 0 0 1 1.25-1.25Z",
};

/** Whether the site draws a mark for this platform (PlatformIcon draws nothing for one it does not). */
export function hasPlatformIcon(platform: string): boolean {
  return platform === "streamplace" || String(normalizePlatform(platform)) in PATHS;
}

export default function PlatformIcon({
  platform,
  size = "1em",
  className,
}: {
  platform: string;
  size?: number | string;
  className?: string;
}) {
  // stream.place ships an official full-color, multi-path SVG (magenta, layered
  // opacity) that can't render as a single currentColor path. Serve it as an
  // asset so the dev can swap the file without touching this component. Sized
  // like the inline glyphs (em or px) and center-aligned for inline contexts.
  if (platform === "streamplace") {
    const dim = typeof size === "number" ? `${size}px` : size;
    return (
      <img
        src="/streamplace.svg"
        alt=""
        aria-hidden="true"
        className={className}
        style={{ width: dim, height: dim, display: "inline-block", verticalAlign: "middle", objectFit: "contain" }}
      />
    );
  }

  const d = PATHS[String(normalizePlatform(platform))];
  if (!d) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d={d} fillRule="evenodd" />
    </svg>
  );
}
