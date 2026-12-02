"use client";

import { CHAT_FONT } from "@/app/lib/chatFont";
import { useState, useEffect, useId, useMemo } from "react";
import { FoldRegion } from "@/app/components/chrome";
import { RoomStateEvent } from "matrix-js-sdk";
import type { Room, RoomMember } from "matrix-js-sdk";
import { Avatar } from "@/app/components/Avatar";
import { memberAvatar } from "@/app/lib/matrixDisplay";
import { NameMark } from "@/app/components/PlatformIcon";
import { PresenceDot } from "@/app/components/PresenceDot";
import { useUserColors, useWantUserStyles } from "@/app/lib/useUserColors";
import { usernameColor } from "@/app/lib/avatarColor";
import { readableColor } from "@/app/lib/colors";
import { memberContentColor } from "@/app/lib/matrixProfileColor";
import { usePresence, presenceOf, matrixSnapshotOf } from "@/app/lib/usePresence";
import { deriveState, presenceLine } from "@/app/lib/presenceState";
import { groupMembers, type MemberView, type Category, type MemberBadge } from "@/app/lib/memberGroups";
import { MemberCard, memberName, fromDiscord, usernameStyle } from "@/app/components/MemberCard";
import { siteName } from "@/app/lib/siteName";
import { useCommunityLadder } from "@/app/lib/communityAnswer";
import { NickName } from "@/app/lib/adminNicknames";
import { useUserLooks } from "@/app/lib/useUserLooks";
import { lookAvatar, personIdOf } from "@/app/lib/userStyleStore";
import { oneRowPerPerson } from "@/app/lib/puppetAlias";

// The members list: Streamer > Staff > Mods > Bots > Supporters > Members >
// Discord, from the server's role ladder (names, colours, which roles get a
// group); the service account and the forum reader are never listed. Live
// people first inside each, a 14-day fold into "Inactive", the Discord group
// collapsed by default (ghosts carry no presence and no reachable "last
// active"), and the on-site counts in the heading.

const OPEN_KEY = "bb_members-open";
type GroupKey = Category | "inactive";
const DEFAULT_OPEN: Record<GroupKey, boolean> = {
  streamer: true, staff: true, mods: true, bots: true, supporters: true, members: true, discord: false, inactive: false };

/** A row's badge by rung; its tooltip is the rung's word (memberGroups). */
const BADGE_ICON: Record<MemberBadge["rung"], string> = { streamer: "👑", staff: "🛡️", mods: "🛡️", bots: "🤖" };

function readOpen(): Record<GroupKey, boolean> {
  try {
    const raw = sessionStorage.getItem(OPEN_KEY);
    return raw ? { ...DEFAULT_OPEN, ...(JSON.parse(raw) as Partial<Record<GroupKey, boolean>>) } : DEFAULT_OPEN;
  } catch { return DEFAULT_OPEN; }
}

// Username colour with the same precedence as the message row: explicit
// per-user colour → the member event's username-colour field → deterministic hash — then lifted
// to a readable contrast on the dark panel (readableColor, 4.5:1, hue kept), the rule the live
// chat's names already follow (chatNameColor.ts). Task 84 (k: "inconsistent shadow being used for
// names in the member list"): every name here carries the same shadow, but a very dark chosen
// colour (a deep red) drowned in it and read as a dark glow while light names read clean. The
// person's colour stays theirs; it is only lifted until it reads, as in the chat.
function memberColor(m: RoomMember, userColors: Record<string, string>): string {
  const fromMember = memberContentColor(m.events?.member?.getContent() as Record<string, unknown> | undefined);
  return readableColor(userColors[m.userId] ?? fromMember ?? usernameColor(memberName(m)));
}

export function MemberList({ room, myUserId, onMessage, moderationScope }: {
  room: Room;
  myUserId?: string;
  /** Open (or create) a DM with this user — shown as "Message" on the card. */
  onMessage?: (userId: string) => void;
  /** Which channels one moderation action from this list's card covers. */
  moderationScope?: () => Room[];
}) {
  const userColors = useUserColors();
  const looks = useUserLooks();
  const [members, setMembers] = useState<RoomMember[]>(() => room.getJoinedMembers());
  useWantUserStyles(members.map((m) => m.userId));
  const [card, setCard] = useState<{ m: RoomMember; x: number; y: number } | null>(null);
  const [open, setOpen] = useState<Record<GroupKey, boolean>>(readOpen);
  const dir = usePresence();
  const ladder = useCommunityLadder();
  // `Date.now()` is impure and react-hooks/purity refuses it inside useMemo
  // (the brief's own form). This is the escape hatch MemberCard.tsx already
  // uses for the same rule, event-driven instead of a lazy one-shot: `now`
  // re-reads whenever the inputs the grouping depends on change, deferred a
  // microtask so the setState lands outside the effect pass.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { Promise.resolve().then(() => setNow(Date.now())); }, [dir, members]);

  useEffect(() => {
    const refresh = () => setMembers(room.getJoinedMembers());
    room.loadMembersIfNeeded().then(refresh).catch(() => {});
    // Room emits RoomState.members on join/leave/membership changes; a
    // RoomMember-level membership/powerLevel listener never fires here — Room
    // itself never emits those — so don't re-add one.
    room.on(RoomStateEvent.Members, refresh);
    return () => { room.off(RoomStateEvent.Members, refresh); };
  }, [room]);

  const toggle = (k: GroupKey) => setOpen((o) => {
    const next = { ...o, [k]: !o[k] };
    try { sessionStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch {}
    return next;
  });

  // The rule runs once per poll tick / membership change, not per render.
  const { groups, inactive, badges, byId, alsoDiscord } = useMemo(() => {
    const byId = new Map<string, { m: RoomMember; view: MemberView; lastActive: number | null; site: ReturnType<typeof presenceOf> }>();
    // Not just `!!dir`: a directory answer with an empty users map is
    // indistinguishable from "no answer yet" (in practice it means the route
    // failed before it could 500 the poller into keeping the last good dir —
    // see loadPresenceDirectory's now-unswallowed error), so treat it the
    // same as unknown rather than as "confirmed, nobody's here".
    const known = !!dir && Object.keys(dir.users).length > 0;
    // One row per person (ADR 0158): a Discord puppet whose person is listed too is folded into them.
    const one = oneRowPerPerson(members.map((m) => m.userId), looks);
    const listed = new Set(one.ids);
    const views: MemberView[] = members.filter((m) => listed.has(m.userId)).map((m) => {
      const site = presenceOf(dir, m.userId);
      const { state, lastActive, inactive } = deriveState(site, matrixSnapshotOf(room, m.userId), now);
      const view: MemberView = {
        userId: m.userId, label: looks[m.userId]?.n ?? memberName(m), powerLevel: m.powerLevel,
        fromDiscord: fromDiscord(m),
        // Before the directory's first real answer, `known` is false and every
        // site-only member reads back with no lastActive — that's "unknown",
        // not "unseen for 14 days", so the fold waits for a real answer
        // instead of folding (nearly) the whole list for the length of one
        // network round-trip or a directory error.
        supporter: site?.supporter ?? false, state, inactive: known ? inactive : false,
      };
      byId.set(m.userId, { m, view, lastActive, site });
      return view;
    });
    return { ...groupMembers(views, ladder), byId, alsoDiscord: one.alsoDiscord };
  }, [members, dir, room, now, ladder, looks]);

  const rows = (list: MemberView[]) => list.map((v) => {
    const entry = byId.get(v.userId);
    if (!entry) return null;
    const { m, lastActive, site } = entry;
    // A row that wears a person's name wears their picture (lookAvatar, task 70 round 5).
    const picture = lookAvatar(looks, m.userId, memberAvatar(m), (id) => memberAvatar(room.getMember(id)));
    const badge = badges.get(v.userId);
    return (
      <button key={v.userId} type="button" data-member={v.userId}
        onClick={(e) => setCard({ m, x: e.currentTarget.getBoundingClientRect().left, y: e.clientY })}
        className="mx-member w-full min-h-11 px-3 py-1 flex items-center gap-2 hover:bg-surface-1 rounded-md text-left transition-colors">
        <span className="relative shrink-0">
          <Avatar mxcUrl={picture} name={v.label} size="md" />
          <span className="absolute -bottom-0.5 -right-0.5">
            <PresenceDot state={v.state} title={presenceLine(v.state, lastActive, now)} />
          </span>
        </span>
        <span className="flex-1 min-w-0">
          <span className="block truncate text-shadow-chat" style={{ fontSize: CHAT_FONT, ...usernameStyle, color: memberColor(m, userColors) }}>
            <NickName name={v.label} matrixId={personIdOf(looks, v.userId)} />
            {(v.fromDiscord || alsoDiscord.has(v.userId)) && <NameMark platform="discord" className="ml-1" />}
          </span>
          {site?.statusText && <span data-status-text className="block truncate text-3xs text-muted">{site.statusText}</span>}
        </span>
        {badge && <span data-badge className="shrink-0 text-3xs" title={badge.label}>{BADGE_ICON[badge.rung]}</span>}
      </button>
    );
  });

  // A heading that never collapses is not a control — rendering it as a
  // button gave keyboard/AT users a focus stop that does nothing on
  // activation. Only the two collapsible headings (Discord, Inactive) are
  // buttons, and they carry aria-expanded so their state is announced.
  const regionBase = useId();
  const regionOf = (key: GroupKey) => `${regionBase}-${key}`;
  const heading = (key: GroupKey, label: string, count: number, collapsible: boolean, shown?: boolean, colour?: string | null) =>
    collapsible ? (
      <button type="button" data-group={key} aria-expanded={!!shown} aria-controls={regionOf(key)} onClick={() => toggle(key)}
        className="w-full px-3 text-3xs uppercase tracking-wider text-muted mb-1 text-left hover:text-body">
        {label} — {count}
      </button>
    ) : (
      <p data-group={key} className="w-full px-3 text-3xs uppercase tracking-wider text-muted mb-1 text-left cursor-default"
        style={colour ? { color: colour } : undefined}>
        {label} — {count}
      </p>
    );

  return (
    // Always a narrow pane (data-mx-pane). Each row's picture is the avatar scale's md step
    // (Discord's 32px member list), whatever the chat rows' Avatar-size slider.
    <div data-mx-pane="narrow" className="h-full overflow-y-auto no-scrollbar py-2">
      {dir && (
        <p data-presence-counts className="px-3 pb-2 text-3xs text-muted">
          {dir.counts.onSite} on {siteName()} · {dir.counts.inCommunity} in the community
        </p>
      )}
      {groups.map((g) => {
        const collapsible = g.key === "discord";
        const shown = collapsible ? open[g.key] : true;
        return (
          <div key={g.key} className="mb-2">
            {heading(g.key, g.label, g.members.length, collapsible, shown, g.colour)}
            {collapsible
              ? <FoldRegion open={!!shown} id={regionOf(g.key)} label={g.label} lazy><div data-group-rows={g.key}>{rows(g.members)}</div></FoldRegion>
              : <div data-group-rows={g.key}>{rows(g.members)}</div>}
          </div>
        );
      })}
      {inactive.length > 0 && (
        <div className="mb-2">
          {heading("inactive", "Inactive", inactive.length, true, open.inactive)}
          <FoldRegion open={!!open.inactive} id={regionOf("inactive")} label="Inactive" lazy><div data-group-rows="inactive">{rows(inactive)}</div></FoldRegion>
        </div>
      )}

      {card && (
        <MemberCard member={card.m} room={room} x={card.x} y={card.y} side="left"
          color={memberColor(card.m, userColors)}
          canMessage={!!onMessage && card.m.userId !== myUserId}
          onMessage={() => { onMessage?.(card.m.userId); setCard(null); }}
          scopeRooms={moderationScope ? moderationScope() : [room]}
          myUserId={myUserId ?? ""}
          onClose={() => setCard(null)} />
      )}
    </div>
  );
}
