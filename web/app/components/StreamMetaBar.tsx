"use client";

import type { ReactNode } from "react";
import { Heart, SealCheck, CaretDown, CaretUp } from "@phosphor-icons/react/dist/ssr";
import type { PastStream } from "@/app/lib/pastStreams";
import type { PlaylistVideo } from "@/app/features/player";
import { useReplayT } from "@/app/lib/replayState";
import { clock } from "@/app/lib/pastStreamTimeline";
import PlatformIcon, { PLATFORM_COLORS } from "./PlatformIcon";
import { initials, formatCount, type CommunityStatus } from "@/app/lib/streamView";
import { type Vod } from "@/app/lib/vods";
import { Bar, BarButton } from "@/app/components/chrome";
import { siteName } from "@/app/lib/siteName";
import { usePlayerFallbacks } from "@/app/lib/plugins/player";
import { CommunityChooser } from "./CommunityChooser";
import type { PlayerState } from "@/app/lib/playerSource";
import { useImgFallback, checkImgFailed } from "@/app/lib/useImgFallback";
import { avatarStyle } from "@/app/lib/avatarSize";
import { useClientValue } from "@/app/lib/useClientState";

/** A 28px circle in flow (Support, or the featured Visit channel).
 *  Resting geometry: `pad` + 13 (the icon every caller renders) + `pad` = 28
 *  wide, 28 tall, icon centred — 7.5 + 13 + 7.5 (no gloss, no border). A
 *  circle never changes size: its label is laid over the bar (moneyPill). */
// One flat shape — 28px, no gloss, no border, the site's one press (`.press`);
// `money-hit` gives touch a 44px-tall tap area (globals.css).
const moneyCircle = (skin: string) =>
  `group/money press relative inline-flex items-center justify-center h-[28px] min-w-[28px] rounded-full font-semibold text-xs whitespace-nowrap shrink-0 money-hit ${skin}`;
/** The label: a pill laid over the circle and the bar to its left — the word,
 *  then the circle's own icon at the circle's own place, so at rest the pill's
 *  right 28px are exactly the circle. Hover or keyboard focus opens a clip
 *  from the circle leftward and fades it in: a clip and an opacity, never a
 *  size in the flow, so nothing beside the circle moves. It takes no pointer:
 *  the pointer always hits the circle under it, and that circle's label is the
 *  one showing. Its fill must be opaque — it covers the title's end — so the
 *  circle's own fill is carried over (`inherit`). */
const moneyPill =
  "absolute inset-y-0 right-0 flex items-center gap-1.5 pl-2.5 pr-[7.5px] rounded-full pointer-events-none opacity-0 [clip-path:inset(0_0_0_calc(100%-28px)_round_14px)] transition-[opacity,clip-path] duration-(--anim-default) group-hover/money:opacity-100 group-hover/money:[clip-path:inset(0_round_14px)] group-focus-visible/money:opacity-100 group-focus-visible/money:[clip-path:inset(0_round_14px)] [background:inherit]";

function MoneyLabel({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return <span className={moneyPill} aria-hidden="true"><span>{children}</span>{icon}</span>;
}
// The bar's picture (streamer, featured channel, playlist): the avatar scale's md step.
const BAR_PIC = avatarStyle("md");

/** The YouTube glyph on the featured "Visit channel" circle — unchanged path data, just no longer inline. */
function YoutubeGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 13 13" fill="currentColor">
      <path d="M12.7 3.8a1.6 1.6 0 0 0-1.1-1.1C10.5 2.4 6.5 2.4 6.5 2.4s-4 0-5.1.3A1.6 1.6 0 0 0 .3 3.8C0 4.9 0 6.5 0 6.5s0 1.6.3 2.7a1.6 1.6 0 0 0 1.1 1.1c1.1.3 5.1.3 5.1.3s4 0 5.1-.3a1.6 1.6 0 0 0 1.1-1.1c.3-1.1.3-2.7.3-2.7s0-1.6-.3-2.7zM5.2 8.4V4.6l3.4 1.9-3.4 1.9z" />
    </svg>
  );
}

type StreamMetaBarProps = {
  /** Desktop auto-hide (theatre / compact): parked past the bottom edge, revealed on proximity. */
  overlay: boolean;
  /** Out of the flow (mobile compact). Never the keyboard — see barVisibility.ts. */
  hidden: boolean;
  live: boolean;
  /** The community entry this viewer watches (their pick, else the featured one). */
  community: CommunityStatus | null;
  /** Every community entry live now (featured first): the chooser shows with more than one. */
  communities: readonly CommunityStatus[];
  onPickCommunity: (key: string) => void;
  tab: PlayerState["tab"];
  streamerAvatar: string | null;
  /** The streamer's display name (instance key streamer.displayName, from the server render);
   *  "" when the install has none, and the bar then shows the site's name alone. */
  streamerName: string;
  pfpFailed: boolean;
  setPfpFailed: (v: boolean) => void;
  streamTitle: string;
  selectedVod: Vod | null;
  followerCount: number | null;
  liveViewers: number | null;
  /** The Support button: opens the Support window (useSupportEntry); null = nowhere to go, no button. */
  onSupport: (() => void) | null;
  /** The site's own past stream playing in the Replay tab (loaded), else null. */
  replayStream?: PastStream | null;
  /** The playlist's video as YouTube's player names it; null until it answers. */
  playlistVideo?: PlaylistVideo | null;
  /** The band under this bar (ReplayBand): its state and toggle; null = no past stream plays here. */
  band?: { open: boolean; onToggle: () => void } | null;
};

/** A past stream's line: its date · its length · the chapter playing now. */
function ReplayLine({ stream }: { stream: PastStream }) {
  const t = useReplayT();
  const chapter = stream.chapters.reduce<string | null>((at, c) => (c.t <= t ? c.title : at), null);
  // The viewer's own date; the server render (no viewer clock) says UTC until hydration.
  const dayIn = (timeZone?: string) => new Date(stream.startedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
  const day = useClientValue(() => dayIn(), dayIn("UTC"));
  return <span>{[day, stream.length > 0 ? clock(stream.length) : null, chapter ? `now: ${chapter}` : null].filter(Boolean).join(" · ")}</span>;
}

// The player's bottom Bar — ONE ROW, always: avatar · title (truncates) · meta
// line (truncates) · the Support button. A second row would be dead space, and
// would keep the two panels' bottom bars from lining up.
//
// Width behaviour: the action is a 28px circle in a normal in-flow flex row
// (gap-1.5, shrink-0) — there is no fixed box. The title block gets every
// other pixel in the row (flex-1, min-w-0) and truncates. A hovered or focused
// circle's label opens OVER the bar to its left (moneyPill): no size in the
// row changes, so nothing moves on a hover.
//
// The colour comes from the viewer (settingsRegistry donateColor), with
// inkOn() picking a readable label: --color-on-accent is a fixed near-black, so
// a viewer choosing a dark fill would otherwise get an unreadable button.
export function StreamMetaBar({
  overlay, hidden, live, community, communities, onPickCommunity, tab, streamerAvatar, streamerName, pfpFailed, setPfpFailed, streamTitle,
  selectedVod, followerCount, liveViewers, onSupport,
  replayStream = null, playlistVideo = null, band = null,
}: StreamMetaBarProps) {
  // The community block keys on the SELECTED source, not on the streamer being offline:
  // the status endpoint never supplies a community while they are live, so for that
  // case the two are the same — but gating on `!live` put the featured
  // streamer's avatar and "Visit Channel" under a fallback's title.
  const onCommunity = tab === "community";
  const { fallbackFor } = usePlayerFallbacks();
  const fallback = fallbackFor(tab);
  const featured = onCommunity && community ? community : null;
  // The fallback playlist: Community is selected and nobody is live.
  const playlist = onCommunity && !community;
  // The featured streamer's picture comes from another platform: a failed one shows their initials.
  const { ok: featuredPicOk, ref: featuredPicRef, onError: onFeaturedPicError } = useImgFallback(featured?.avatar_url);

  // A streamer's own site usually carries their name: then the title says it once.
  const site = siteName();
  const sameName = streamerName.trim().toLowerCase() === site.trim().toLowerCase();
  const homeTitle = streamerName.trim() && !sameName ? `${streamerName} · ${site}` : site;
  const title =
    fallback ? fallback.title
    : tab === "replay" ? (replayStream?.title ?? selectedVod?.title ?? homeTitle)
    : featured ? (featured.stream_title || featured.display_name)
    : playlist ? (playlistVideo?.title ?? "")
    : live && streamTitle ? streamTitle
    : homeTitle;
  // Each circle's icon is drawn twice: in the circle, and at the same place in its label.
  const visitIcon = featured?.youtube_channel_id ? <YoutubeGlyph /> : <PlatformIcon platform="twitch" size="13px" />;
  const supportIcon = <Heart size={13} weight="fill" />;

  return (
    <Bar
      slot="bottom"
      name="video-bottom"
      overlay={overlay}
      hidden={hidden}
      background={overlay ? "var(--glass-bg)" : "var(--panel-bar-bg)"}
      center={
        <div className="flex items-center gap-3 min-w-0 w-full h-full">
          {featured ? (
            featured.avatar_url && featuredPicOk ? (
              <img src={featured.avatar_url} alt={featured.display_name} className="avatar" style={BAR_PIC} ref={featuredPicRef} onError={onFeaturedPicError} />
            ) : (
              <div className="avatar bg-red-900/60 flex items-center justify-center text-xs font-bold select-none text-red-200" style={BAR_PIC}>
                {initials(featured.display_name)}
              </div>
            )
          ) : playlist ? (
            <div className="avatar bg-surface-2 flex items-center justify-center text-body-dim" style={BAR_PIC} aria-hidden="true">
              <PlatformIcon platform="community" size={16} />
            </div>
          ) : streamerAvatar && !pfpFailed ? (
            <img src={streamerAvatar} alt={streamerName} className="avatar" style={BAR_PIC} ref={(img) => checkImgFailed(img, () => setPfpFailed(true))} onError={() => setPfpFailed(true)} />
          ) : (
            <div className="avatar bg-blue-700 flex items-center justify-center text-xs font-bold select-none" style={BAR_PIC}>
              {initials(streamerName || siteName())}
            </div>
          )}

          {/* The block that GIVES: every pixel the fixed-width actions box
              doesn't take. min-w-0 lets it shrink below its content. */}
          <div className="flex-1 min-w-0">
            <div
              className="font-semibold leading-tight truncate text-heading"
              style={{ fontFamily: "var(--shell-font, inherit)", fontSize: "var(--title-size, 0.875rem)" }}
            >
              {title}
            </div>
            {/* A BLOCK box with inline children, not a flex row. `truncate` is
                overflow+text-overflow+nowrap, and `text-overflow: ellipsis` only
                acts on a block container's OWN inline content — on a flex box it
                is inert, and the line would hard-clip mid-glyph. The spacing is
                `mr-1.5` on each child but the last, and the seal renders
                inline-block (align-[-2px] puts it back on the text baseline). */}
            <div className="mt-0.5 text-xs text-secondary whitespace-nowrap truncate">
              {featured ? (
                <span className="font-semibold text-body mr-1.5">{featured.display_name}</span>
              ) : playlist ? (
                playlistVideo?.channel ? <span className="font-semibold text-body">{playlistVideo.channel}</span> : null
              ) : tab === "replay" && replayStream ? (
                <ReplayLine stream={replayStream} />
              ) : tab === "replay" && selectedVod ? (
                <span className="tabular-nums">{[selectedVod.duration, selectedVod.when].filter(Boolean).join(" · ")}</span>
              ) : (
                <>
                  <span className="font-semibold text-body mr-1.5">{streamerName || siteName()}</span>
                  <SealCheck size={13} weight="fill" color="#7dd9a8" className="inline-block align-[-2px] mr-1.5" />
                  {followerCount !== null && <span className="mr-1.5">· {formatCount(followerCount)} followers</span>}
                  {live && liveViewers !== null && <span className="mr-1.5">· {formatCount(liveViewers)} watching</span>}
                </>
              )}
            </div>
          </div>

          {/* The action: a 28px circle in a normal in-flow flex row. Hover or
              keyboard focus opens its label over the bar to its left; nothing
              moves. Phones have no hover: the circle only. */}
          {featured && <CommunityChooser communities={communities} shownKey={featured.key} onPick={onPickCommunity} />}
          <div className="flex items-center gap-1.5 shrink-0 h-[28px]">
            {featured ? (
              // A featured entry from Twitch alone has no YouTube channel to visit: its Twitch one.
              <a
                href={featured.youtube_channel_id
                  ? `https://youtube.com/channel/${featured.youtube_channel_id}`
                  : `https://twitch.tv/${encodeURIComponent(featured.twitch_login ?? "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className={moneyCircle("px-[7.5px] text-on-accent hover:brightness-110")}
                style={{ backgroundColor: featured.youtube_channel_id ? PLATFORM_COLORS.youtube : PLATFORM_COLORS.twitch }}
                title="Visit channel"
                aria-label="Visit channel"
              >
                {visitIcon}
                <MoneyLabel icon={visitIcon}>Visit channel</MoneyLabel>
              </a>
            ) : onSupport && (
              // One Support button (k, 2026-12-13): the Support window holds the subscription, the
              // tip, the gift, the currency's top-up and any outside link (useSupportEntry).
              <button
                type="button"
                onClick={onSupport}
                title="Support"
                aria-label="Support"
                className={moneyCircle("px-[7.5px] hover:brightness-110")}
                style={{ backgroundColor: "var(--donate-color)", color: "var(--donate-ink, var(--color-on-accent))" }}
              >
                {supportIcon}
                <MoneyLabel icon={supportIcon}>Support</MoneyLabel>
              </button>
            )}
          </div>
        </div>
      }
      // The band under this bar (a past stream's position bar, chapters, search and sources).
      trailing={band && (
        <BarButton
          size="touch"
          icon={band.open ? <CaretUp size={13} weight="bold" /> : <CaretDown size={13} weight="bold" />}
          label={band.open ? "Fold panel" : "Unfold panel"}
          active={band.open}
          expanded={band.open}
          onClick={band.onToggle}
        />
      )}
    />
  );
}
