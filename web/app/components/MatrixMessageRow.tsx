"use client";

import { rowBasisCalc } from "@/app/lib/chatFont";
import { useState, useMemo, memo } from "react";
import type { Room, RoomMember, MatrixEvent } from "matrix-js-sdk";
import { renderText } from "@/app/lib/renderText";
import { keepFocus, keepFocusCoarse } from "@/app/lib/keepFocus";
import { countThreadReplies, lastThreadReply } from "@/app/lib/matrixThreads";
import { usernameColor } from "@/app/lib/avatarColor";
import { memberContentColor } from "@/app/lib/matrixProfileColor";
import { copyText } from "@/app/lib/clipboard";
import type { EmoteMap } from "@/app/lib/useEmotes";
import { EMPTY_REACTIONS, type ReactionAgg, type ReactionExtra } from "@/app/lib/matrixReactions";
import { snippet } from "@/app/lib/textFormat";
import { formatChatTime, communityHeaderParts, type TsFormat } from "@/app/lib/chatTime";
import { memberName, memberAvatar } from "@/app/lib/matrixDisplay";
import { senderLabel as discordLabel } from "@/app/lib/discordSender";
import { NameMark } from "@/app/components/PlatformIcon";
import { useBadges, badgesForMatrixId } from "@/app/lib/BadgesContext";
import { Avatar } from "./Avatar";
import { AVATAR_PX, type AvatarStep } from "@/app/lib/avatarSize";
import { stripReplyFallback } from "@/app/lib/stripReplyFallback";
import { sanitizeMatrixHtml } from "@/app/lib/matrixHtml";
import { LinkPreview } from "./LinkPreview";
import type { MsgMenuCtx } from "./msgMenuItems";
import { messageBody, rowPreviewCards, ReactionPills, useRowMenus } from "./messageRowParts";
import { mediaKindLabel } from "@/app/lib/mediaKind";
import { ForumVoteControl } from "./ForumVoteControl";
import { MemberCard } from "./MemberCard";
import { PronounMark } from "./PronounMark";
import { useAdminNickname, nicknameTitle, NickName } from "@/app/lib/adminNicknames";
import { usernameStyleCSS, usernameStyleAnimClass } from "@/app/lib/usernameStyles";
import { useAnimFence } from "@/app/lib/animFence";
import { useUserLooks, type UserLooks } from "@/app/lib/useUserLooks";
import { lookAvatar, personIdOf } from "@/app/lib/userStyleStore";
import { withoutStaffBadges } from "@/app/lib/puppetAlias";
import { useWantUserStyles } from "@/app/lib/useUserColors";
import type { EchoState } from "@/app/lib/localEcho";
import { NotSentLine } from "./NotSentLine";
import { lockCopy } from "@/app/lib/keyWait";
import { useReplyTarget } from "@/app/lib/replyTarget";
import { COMMUNITY } from "@/app/lib/communityName";

const NO_LOOKS: UserLooks = {};
/** The head avatar's thumbnail in Cozy is fetched for the gutter's size (globals.css
 *  `--mx-gutter-avatar-base`, the scale's lg step): it only picks how sharp the picture is,
 *  never its box. */
const GUTTER_AVATAR_PX = AVATAR_PX.lg;

// ─── Reply preview (quoted message) ──────────────────────────────────────────

/** The quote's text: the original's first line (CSS cuts it to the row), a media kind, or the
 *  lock copy. Never the SDK's "** Unable to decrypt **" body. */
function quoteText(ev: MatrixEvent): string {
  const lock = lockCopy(ev, false);
  if (lock !== undefined) return lock;
  const content = ev.getContent() as Record<string, unknown>;
  const kind = mediaKindLabel(ev.getType(), content.msgtype);
  if (kind) return kind;
  const firstLine = stripReplyFallback((content.body as string) ?? "").trim().split("\n")[0] ?? "";
  return snippet(firstLine, 200);
}

function ReplyPreview({
  room,
  eventId,
  onOpenMember,
  onJump,
}: {
  room: Room;
  eventId: string;
  /** Opens the shared member card for the quoted sender (absent = deleted quote, no member found). */
  onOpenMember?: (member: RoomMember, e: React.MouseEvent) => void;
  /** Jump to the original; absent = the quote is a plain block (the thread panel). */
  onJump?: (id: string) => void;
}) {
  const target = useReplyTarget(room.client, room, eventId);
  const quoted = target.state === "loaded" ? target.ev.getSender() ?? null : null;
  // A Discord bridge puppet whose person shows their links is quoted under the person (ADR 0158).
  const quoteLooks = useUserLooks();
  useWantUserStyles(quoted ? [quoted] : []);
  const nick = useAdminNickname({ matrixId: quoted ? personIdOf(quoteLooks, quoted) : null });
  const quoteStyle = { fontSize: "var(--text-chat-xs)" };
  if (target.state !== "loaded") {
    const say = target.state === "loading" ? "Loading reply…" : target.state === "deleted" ? "Reply to deleted message" : "Original message isn't available";
    return (
      <div className="mb-1 pl-2 border-l-2 border-control text-muted italic leading-snug truncate" style={quoteStyle} data-reply-state={target.state}>
        {say}
      </div>
    );
  }
  const ev = target.ev;
  const senderId = ev.getSender() ?? "";
  const member = room.getMember(senderId);
  // The bridge writes its own "(Discord)" into the ghost's displayname;
  // senderLabel strips it and flags the sender so the platform shows as a
  // glyph, not prose inside a name.
  const { label: bridgedLabel, fromDiscord } = discordLabel(memberName(member, senderId), senderId);
  const senderLabel = quoteLooks[senderId]?.n ?? bridgedLabel;
  const preview = quoteText(ev);
  // An admin's nickname takes the name's place; the colour stays the real name's.
  const nameTitle = nick ? nicknameTitle(nick, senderLabel) : fromDiscord ? `${senderLabel} (via Discord)` : undefined;
  return (
    <div
      className="mb-1 flex min-w-0 gap-1.5 pl-2 border-l-2 border-control text-muted leading-snug"
      style={quoteStyle}
    >
      {member && onOpenMember ? (
        <button
          type="button"
          aria-label={`Open member card for ${senderLabel}`}
          onClick={(e) => onOpenMember(member, e)}
          className="min-w-0 max-w-[50%] shrink-0 truncate text-left"
          title={nameTitle}
          style={{ color: usernameColor(senderLabel), fontFamily: "var(--chat-username-font, inherit)", fontWeight: "var(--chat-username-weight, 600)" as React.CSSProperties["fontWeight"], filter: "saturate(var(--chat-username-sat, 1))" }}>
          {nick ?? senderLabel}
          {fromDiscord && (
            <NameMark platform="discord" className="ml-1" />
          )}
        </button>
      ) : (
        <span className="min-w-0 max-w-[50%] shrink-0 truncate" title={nameTitle} style={{ color: usernameColor(senderLabel), fontFamily: "var(--chat-username-font, inherit)", fontWeight: "var(--chat-username-weight, 600)" as React.CSSProperties["fontWeight"], filter: "saturate(var(--chat-username-sat, 1))" }}>
          {nick ?? senderLabel}
          {fromDiscord && (
            <NameMark platform="discord" className="ml-1" />
          )}
        </span>
      )}
      {onJump ? (
        <button
          type="button"
          aria-label="Jump to the original message"
          onClick={() => onJump(eventId)}
          className="min-w-0 flex-1 truncate text-left hover:text-strong focus-visible:outline focus-visible:outline-edge-bright">
          {preview}
        </button>
      ) : (
        <span className="truncate">{preview}</span>
      )}
    </div>
  );
}

// ─── Shared message row ──────────────────────────────────────────────────────

function MatrixMessageRowImpl({
  ev,
  room,
  myUserId,
  emotes = {},
  ownColor,
  userColors = {},
  onReply,
  onMention,
  reactions = EMPTY_REACTIONS,
  onReact,
  onUnreact,
  onEdit,
  onDelete,
  onOpenThread,
  activeThreadRootId = null,
  hideThread = false,
  tsFormat = "standard" as TsFormat,
  tick,
  threadCount: threadCountProp,
  lastReply: lastReplyProp,
  editedContent = null,
  grouped = false,
  voteScore,
  myVote = null,
  onVote,
  bodyOverride,
  pinned,
  onTogglePin,
  highlighted,
  mentioned,
  onMessageUser,
  moderationScope,
  groupEnd = false,
  alt = false,
  looks = NO_LOOKS,
  avatarStep = "line",
  gutterAvatar = true,
  showEdited = true,
  echo = "sent",
  onRetry,
  onDrop,
  onJumpToReply,
  lock,
}: {
  ev: MatrixEvent;
  room: Room;
  myUserId: string;
  emotes?: EmoteMap;
  ownColor?: string | null;
  /** Platform-chosen name colors keyed by matrix_id (useUserColors). */
  userColors?: Record<string, string>;
  onReply?: (ev: MatrixEvent) => void;
  onMention?: (userId: string) => void;
  /** Aggregated reactions for this event (from aggregateReactions). */
  reactions?: ReactionAgg[];
  onReact?: (ev: MatrixEvent, key: string, extra?: ReactionExtra) => void;
  onUnreact?: (reactionEventId: string) => void;
  onEdit?: (ev: MatrixEvent) => void;
  onDelete?: (ev: MatrixEvent) => void;
  /** Open this message's thread (root or, if it's a reply, its thread root). */
  onOpenThread?: (ev: MatrixEvent) => void;
  /** Root id of the open thread — highlights this row's chip when it matches. */
  activeThreadRootId?: string | null;
  /** Inside the thread panel: suppress the thread chip + thread action. */
  hideThread?: boolean;
  /** Timestamp display format (settings → Text → Timestamp format). */
  tsFormat?: TsFormat;
  /** Bumped once a minute (only while a "rel" format is in play) so this
   *  memoized row re-renders and recomputes formatChatTime's "now". Read by
   *  rowPropsEqual only — nothing in the body reads its value. */
  tick?: number;
  /**
   * Precomputed thread summary for this row. The parent already scans the
   * timeline once per refresh, so deriving these here would make every
   * rendered row repeat that scan. Both are omitted by callers that don't
   * render thread chips; the row falls back to computing them itself.
   */
  threadCount?: number;
  lastReply?: MatrixEvent | null;
  /** Latest edited content (m.new_content) for this event, if edited. */
  editedContent?: Record<string, unknown> | null;
  /** Continuation of the previous message from the same sender (no avatar/header). */
  grouped?: boolean;
  /** Forum vote score for this event (renders the vote control when onVote set). */
  voteScore?: number;
  /** The caller's own vote on this event. */
  myVote?: -1 | 1 | null;
  /** Cast/clear a vote on this event (forum rooms only). */
  onVote?: (ev: MatrixEvent, direction: -1 | 1) => void;
  /** Forum post root: render this text as the body instead of the raw message
   *  body (which holds the duplicated title + #tags). Empty string = no body
   *  text. For image posts it renders below the image. */
  bodyOverride?: string;
  /** This event is in the room's m.room.pinned_events. */
  pinned?: boolean;
  /** Pin or unpin (`pinned` = its state now); absent when the reader may not. */
  onTogglePin?: (ev: MatrixEvent, pinned: boolean) => void;
  /** Briefly emphasised after a jump-to-message. */
  highlighted?: boolean;
  /** This message names the reader in m.mentions.user_ids (see matrixMentions.ts).
   *  Renders as a permanent amber left bar — painted whenever the message mentions
   *  the reader, jump-highlighted or not, since a mention is a lasting property of
   *  the message. The amber background wash paints only while the row is NOT also
   *  `highlighted`: both washes set `background-color` on the same element, the
   *  cascade can keep only one, so the transient jump-to wash wins while it lasts
   *  and the bar still marks the mention underneath it. */
  mentioned?: boolean;
  /** Message this user from the shared member card — reaches
   *  openOrCreateDM up in MatrixView. Absent = no Message button on the card. */
  onMessageUser?: (userId: string) => void;
  /** Which channels one moderation action from this row's card covers.
   *  A callback, not an array — see rowPropsEqual below. */
  moderationScope?: () => Room[];
  // ── Community settings ──
  /** The last row of its message group — the bubbles layout rounds it. */
  groupEnd?: boolean;
  /** Wears the alternating stripe (Chat rows › Alternating rows; mxRows.ts). */
  alt?: boolean;
  /** Name styles + pronouns by matrix id (useUserLooks) — Chat rows › Name styles / Pronoun symbols. */
  looks?: UserLooks;
  /** The head picture's step on the avatar scale, × Chat rows › Avatar size: line, xs in Compact. */
  avatarStep?: AvatarStep;
  /** Community › Layout is Cozy: the head's picture is fetched at the gutter's size. Only the
   *  thumbnail follows it — WHERE the picture sits is globals.css, keyed off <html>. */
  gutterAvatar?: boolean;
  /** Community › "(edited)" tag. */
  showEdited?: boolean;
  /** The send state of the viewer's own local echo (localEcho.ts `echoState`):
   *  "sending" is faint, "failed" is faint with "Not sent · Retry · Delete".
   *  A prop, not read off `ev` here: the SDK mutates the same MatrixEvent in
   *  place, so only a changed value tells the memo (rowPropsEqual) to re-render. */
  echo?: EchoState;
  /** Retry / Delete for a failed echo (localEcho.ts `retryEcho` / `dropEcho`). */
  onRetry?: (ev: MatrixEvent) => void;
  onDrop?: (ev: MatrixEvent) => void;
  /** Jump to the message a reply quotes. Absent = the quote is a plain block, not a button. */
  onJumpToReply?: (id: string) => void;
  /** The lock row's words while this event can't be read (keyWait.ts `lockCopy`); absent once it
   *  decrypts. A prop, not read off `ev`: the SDK decrypts the same event object in place, so only
   *  a changed value repaints this memoised row. Absent = computed here, unsettled. */
  lock?: string;
  /** Whether `ev` is redacted, as the list saw it. A prop for the same reason as `lock`: the SDK
   *  redacts the same event object in place, so only a changed value repaints this memoised row
   *  (a ban's history deletion redacts a run of rows whose other props never change). */
  redacted?: boolean;
}) {
  // `tick` is a pass-through: its only job is to change once a minute (while a
  // "rel" format is in play) so this memoized row re-renders and recomputes
  // formatChatTime's "now". Nothing here reads its value.
  void tick;
  const badgeState = useBadges();
  const [memberCard, setMemberCard] = useState<{ member: RoomMember; x: number; y: number } | null>(null);
  // "(edited)" tapped: the original text shows under the message.
  const [showOriginal, setShowOriginal] = useState(false);

  const content = ev.getContent() as Record<string, unknown>;
  const senderId = ev.getSender() ?? "";
  // userColors/looks hold only the ids something asked for.
  useWantUserStyles([senderId]);
  const member = room.getMember(senderId);
  // A line that wears a person's name wears their picture (lookAvatar: the ONE decision, task 70 round 5).
  const avatarUrl = lookAvatar(looks, senderId, memberAvatar(member), (id) => memberAvatar(room.getMember(id)));
  // The bridge writes its own "(Discord)" into the ghost's displayname;
  // senderLabel strips it and flags the sender so the platform shows as a
  // glyph, not prose inside a name.
  const { label: bridgedLabel, fromDiscord } = discordLabel(memberName(member, senderId), senderId);
  // A Discord bridge puppet whose person linked that Discord account and shows their links wears
  // the person: their site name, and below their badges and nickname (ADR 0158). The Discord glyph stays.
  const personId = personIdOf(looks, senderId);
  const senderLabel = looks[senderId]?.n ?? bridgedLabel;
  // An admin's nickname for them stands in place of the name (ADR 0148); null for anyone else.
  const nick = useAdminNickname({ matrixId: personId });
  const shownLabel = nick ?? senderLabel;
  const isOwn = senderId === myUserId;
  // Custom username colour carried on the member event (either namespace).
  const memberColor = memberContentColor(member?.events?.member?.getContent() as Record<string, unknown> | undefined);

  // A sender who has left the room has no member object — no card would say
  // anything the row does not (no presence, no power, no Message button), so
  // opening one is a no-op rather than a blank shell.
  const openMemberCard = (e: React.MouseEvent) => {
    if (!member) return;
    const r = e.currentTarget.getBoundingClientRect();
    setMemberCard({ member, x: r.right, y: r.top });
  };

  const relatesTo = content["m.relates_to"] as Record<string, unknown> | undefined;
  // A thread reply's m.in_reply_to is just fallback context for plain clients —
  // Element doesn't render it as a visible quote, and neither do we.
  const isThreadFallback =
    relatesTo?.rel_type === "m.thread" && relatesTo?.is_falling_back === true;
  const replyToId = isThreadFallback
    ? undefined
    : ((relatesTo?.["m.in_reply_to"] as Record<string, unknown>)?.event_id as string | undefined);
  const isReply = !!replyToId;

  const evType = ev.getType();
  // Redaction: own message OR sufficient power level (one SDK check covers both).
  const canRedact =
    !ev.isRedacted() && room.currentState.maySendRedactionForEvent(ev, myUserId);
  // Edit only your own plain-text messages (not images/files/video/audio/stickers/redacted).
  // Your own messages, a picture's or file's caption among them (the edit keeps the file —
  // buildEditContent); not stickers, polls or deleted lines.
  const canEdit =
    isOwn &&
    !ev.isRedacted() &&
    evType === "m.room.message";

  // Edited messages render their latest content; the reply fallback prefix only
  // lives on the original body, so don't strip it from edited content.
  const isEdited = !!editedContent;
  const dc = editedContent ?? content;
  const stripReply = isReply && !isEdited;

  // Bridged rich content (Discord forwards, embeds) lives in `formatted_body`;
  // `body` carries only a lossy markdown-ish FALLBACK — rendering it shows
  // literal `>` quotes and `[label](url)`.
  //
  // formatted_body is hostile input from an authenticated attacker, not trusted
  // bridge output: api/matrix/token hands the browser a raw homeserver access
  // token and there is no send proxy, so any logged-in user can set it to
  // anything. sanitizeMatrixHtml is what makes it safe to render — see its header.
  //
  // `bodyOverride` is a caller-supplied plain-text replacement (forum posts), so it
  // opts out of the HTML path entirely. For edits `dc` is m.new_content, whose
  // formatted_body is already free of the "* " fallback prefix.
  const formattedBody =
    bodyOverride === undefined &&
    dc.format === "org.matrix.custom.html" &&
    typeof dc.formatted_body === "string"
      ? (dc.formatted_body as string)
      : null;
  // Parsing is not free and rows re-render on reactions/edits/thread counts, so
  // memoize on the markup itself.
  const htmlTree = useMemo(
    () => (formattedBody === null ? null : sanitizeMatrixHtml(formattedBody)),
    [formattedBody],
  );

  // Community › Deleted messages › "Show a note" lets a deleted message through
  // (timelineRows.ts); it renders as the note alone — no toolbar, reactions,
  // thread chip or votes.
  const redacted = ev.isRedacted();
  // Nobody received a failed echo: nothing to react to, reply to or thread.
  const failed = echo === "failed";
  const lockText = redacted ? undefined : (lock ?? lockCopy(ev, false));

  let body: React.ReactNode;
  let previewUrls: string[] = [];
  let rawBodyText = "";
  if (redacted) {
    body = <span className="text-muted italic">Message deleted</span>;
  } else if (lockText !== undefined) {
    // Never the SDK's "** Unable to decrypt: … **" body. One line's height held, so the text
    // replaces it in place when the key arrives.
    body = <span data-lock="" className="inline-block text-muted italic" style={{ minHeight: "1lh" }}>{lockText}</span>;
  } else {
    // The shared part (messageRowParts.tsx): the Forums tab renders a message the same way.
    ({ body, previewUrls, rawBodyText } = messageBody({
      evType, content, dc, senderId, senderLabel, shownLabel, fromDiscord, bodyOverride, stripReply, htmlTree, emotes,
    }));
  }

  // Cards come from the capped, embed-aware list — see linkPreviewLimits.ts. Only
  // a bridge ghost can truthfully carry Discord's own unfurl; a native user's
  // hand-written embed markup must not switch the site's own cards off.
  const cards = rowPreviewCards(previewUrls, { fromDiscord, msgtype: dc.msgtype, htmlTree });

  const ts = new Date(ev.getTs());
  // A Discord line wearing its person: their badges without the staff ones (task 70 F5).
  const badges = personId !== senderId ? withoutStaffBadges(badgesForMatrixId(badgeState, personId), badgeState.modBadgeId) : badgesForMatrixId(badgeState, senderId);
  const shortTime = formatChatTime(ts, tsFormat, "community-hover");
  const headerTime = communityHeaderParts(ts, tsFormat);
  const nameColor =
    (isOwn && ownColor) || userColors[senderId] || memberColor || usernameColor(senderLabel);
  // The chat's Name styles + Pronoun symbols (⑥): the same span classes live chat
  // uses, so its <html> switches (.chat-namestyles-off / .chat-pron-off) reach
  // these rows with no re-render. The ARRIVAL animation is left out: it plays as
  // a live line arrives, and a Community row mounts on every scroll and room switch.
  const look = looks[senderId];
  const nameStyle = look?.s ? { ...look.s, entrance: null } : null;
  const nameStyleCss = usernameStyleCSS(nameStyle, nameColor, shownLabel);
  const nameAnimClass = usernameStyleAnimClass(nameStyle);
  const nameInner = (
    <>
      <span className={`chat-un-style ${nameAnimClass}`} style={nameStyleCss}
        {...(nick ? { title: nicknameTitle(nick, senderLabel), "data-admin-nick": "" } : {})}>{shownLabel}</span>
      <PronounMark pronouns={look?.p} />
    </>
  );
  // The original text of an edited message ("(edited)" tapped). getOriginalContent,
  // NOT getContent: the SDK applies a replacement to getContent() itself, so that
  // already reads the edit (found on the throwaway — the "original" showed the new text).
  const originalText = isEdited
    ? stripReplyFallback(((ev.getOriginalContent() as Record<string, unknown>).body as string) ?? "")
    : "";

  // Thread activity — replies that hang off this message. Suppressed inside the
  // thread panel itself (hideThread) so the root/replies don't show nested chips.
  const evId = ev.getId() ?? "";
  const threadCount = hideThread
    ? 0
    : (threadCountProp ?? countThreadReplies(room, evId));
  // Last reply → the chip's Element-style preview (avatar · sender · snippet).
  const lastReply =
    threadCount > 0
      ? (lastReplyProp !== undefined ? lastReplyProp : lastThreadReply(room, evId))
      : null;
  const lrSenderId = lastReply ? (lastReply.getSender() ?? "") : "";
  const lrMember = lastReply ? room.getMember(lrSenderId) : null;
  // label only here, no glyph: this is a one-line thread preview, not a name.
  const lrSender = lastReply ? discordLabel(memberName(lrMember, lrSenderId), lrSenderId).label : null;
  const lrAvatar = memberAvatar(lrMember);
  let lrPreview = "";
  if (lastReply) {
    const lc = lastReply.getContent() as Record<string, unknown>;
    lrPreview = mediaKindLabel(lastReply.getType(), lc.msgtype) ?? snippet(stripReplyFallback((lc.body as string) ?? ""), 42);
  }
  const isThreadReply =
    (relatesTo?.rel_type as string | undefined) === "m.thread" && !!relatesTo?.event_id;
  // A message can seed a thread if it isn't itself a thread reply (replies open
  // their parent thread instead) and isn't redacted.
  const canThread = !!onOpenThread && !hideThread && !isThreadReply && !ev.isRedacted();

  // What this message offers — one list for the ⋯ menu and the long-press sheet. `at` anchors the
  // reaction picker the React item opens.
  const menuCtx = (_at: { x: number; y: number }, openPicker: () => void): MsgMenuCtx => ({
    onReact: onReact ? openPicker : undefined,
    onReply: onReply ? () => onReply(ev) : undefined,
    onThread: canThread ? () => onOpenThread?.(ev) : undefined,
    onMention: onMention ? () => onMention(senderId) : undefined,
    onEdit: onEdit && canEdit ? () => onEdit(ev) : undefined,
    onCopy: () => void copyText(rawBodyText),
    onCopyLink: () => void copyText(`https://matrix.to/#/${room.roomId}/${ev.getId()}`),
    onPin: onTogglePin ? () => onTogglePin(ev, !!pinned) : undefined,
    pinned,
    onDelete: onDelete && canRedact ? () => onDelete(ev) : undefined,
    onRetry: failed && onRetry ? () => onRetry(ev) : undefined,
    onDrop: failed && onDrop ? () => onDrop(ev) : undefined,
  });
  const nameOf = (id: string) => discordLabel(memberName(room.getMember(id), id), id).label;
  // The bar, the ⋯ menu, the long-press sheet and the picker: the shared part (messageRowParts.tsx).
  const { rowRef, rowProps, bar, overlays, toggleReaction } = useRowMenus({
    reactions, emotes, nameOf,
    onReact: onReact ? (key, extra) => onReact(ev, key, extra) : undefined,
    onUnreact,
    onReply: onReply ? () => onReply(ev) : undefined,
    onThread: canThread ? () => onOpenThread?.(ev) : undefined,
    menuCtx, echo, redacted,
  });
  // An animated style pauses while its row is off screen — the same fence as a
  // live-chat row (animFence.ts).
  useAnimFence(rowRef, nameAnimClass !== "");

  return (
    <div
      ref={rowRef}
      data-event-id={ev.getId()}
      // The mention mark (amber edge + tint) is globals.css `.chat-row-mention-mx`,
      // painted only while Behavior › Mentions of me is on; a highlighted
      // (jumped-to) row keeps its accent fill over it (data-hl).
      data-hl={highlighted ? "" : undefined}
      // ⑥: `mx-row` carries the Community layouts (globals.css — cozy is these
      // utilities; compact and bubbles override the spacing), data-head / data-gend
      // mark a group's first and last row, chat-msg-alt is the shared stripe.
      data-head={grouped ? undefined : ""}
      data-gend={groupEnd ? "" : undefined}
      // The row's horizontal inset is globals.css `--mx-row-inset` (the Cozy gutter's gap too).
      // A head row's top padding is globals.css `--mx-head-pad` (the hover bar is anchored to it);
      // every vertical pad is globals.css too — Cozy's from the density scale (--gap-message,
      // --gap-person), so a person's lines pack and one gap opens before the next person.
      className={`group relative mx-row hover:bg-surface-1 touch-no-select ${
        alt ? "chat-msg-alt" : ""
      } ${mentioned ? "chat-row-mention-mx" : ""} ${highlighted ? "bg-accent/15 hover:bg-accent/15" : ""}`}
      // Same reason as ChatMessage's row: a tap on the message TEXT blurs the
      // composer and drops the keyboard, and the text is the biggest target on
      // screen. Coarse-only so desktop drag-selection survives.
      onMouseDown={keepFocusCoarse}
      {...rowProps}
    >
      {/* Hover action bar (desktop) — touch gets the long-press menu. Shares
          `.row-actions` with ChatMessage: one definition of "the row toolbar". */}
      {bar}

      {/* The body column (.mx-body). Cozy (the default layout) pads it by the gutter
          and lifts the head's avatar — or a grouped row's hover time — into that
          padding; Compact and Bubbles leave the avatar in the name line and the text
          the full row width. The layout is a class on <html>, so one markup serves
          all three and a switch never re-renders a row (globals.css, Community). */}
      <div className="mx-body">
        <div className={`min-w-0 pr-6${echo === "sent" ? "" : " opacity-60"}`} data-echo={echo === "sent" ? undefined : echo}>
        {/* The reply quote heads the column, above .mx-main — the block the avatar
            is placed against — so a quote never pushes the picture off its name. */}
        {replyToId && (
          <ReplyPreview room={room} eventId={replyToId} onJump={onJumpToReply} onOpenMember={(m, e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMemberCard({ member: m, x: r.right, y: r.top });
          }} />
        )}
        <div className="mx-main">
        {grouped ? (
          // The gutter's hover time (Cozy; hover devices, and keyboard focus on a row
          // that holds a focusable control). Touch cannot reach a grouped row's time.
          // aria-hidden: the text's tooltip below carries the same time.
          <span className="mx-gutter-time mx-time tabular-nums" aria-hidden="true"
            style={{ fontSize: "var(--text-row-meta)", fontFamily: "var(--chat-ts-font, inherit)", color: "var(--chat-ts-color, #71717a)" }}>
            {formatChatTime(ts, tsFormat, "community-gutter")}
          </span>
        ) : (
          <div className="mx-head flex items-baseline gap-1.5 flex-wrap leading-tight">
            {member ? (
              <button type="button" aria-label={`Open member card for ${senderLabel}`} onClick={openMemberCard} className="mx-avatar shrink-0 self-center rounded-full">
                <Avatar mxcUrl={avatarUrl} name={senderLabel} size={avatarStep} scaled box="--mx-avatar-box" thumb={gutterAvatar ? GUTTER_AVATAR_PX : undefined} />
              </button>
            ) : (
              <span className="mx-avatar shrink-0 self-center"><Avatar mxcUrl={avatarUrl} name={senderLabel} size={avatarStep} scaled box="--mx-avatar-box" thumb={gutterAvatar ? GUTTER_AVATAR_PX : undefined} /></span>
            )}
            {/* `contents` keeps the header's own flex gap between badges; the
                class is what the chat's Badges switch hides (.chat-badges-off). */}
            <span className="chat-badges contents">
              {badges.map((b) => (
                <img key={b.id} src={b.imageUrl} alt={b.name} title={b.name}
                  className="inline-block self-center img-shadow-chat"
                  style={{ height: rowBasisCalc('1.10 * var(--chat-badge-scale, 1)'), width: "auto" }} />
              ))}
            </span>
            {/* The name and its Discord mark, with no gap between them: the mark sits in the name's
                upper-right corner as a pronoun symbol does (NameMark `corner`, nameCornerMark.ts). */}
            <span className="inline-flex min-w-0 items-baseline">
              {member ? (
                <button type="button" aria-label={`Open member card for ${senderLabel}`} onClick={openMemberCard}
                  className="mx-text min-w-0 [overflow-wrap:anywhere] text-left hover:underline cursor-pointer"
                  title={fromDiscord ? `${senderLabel} (via Discord)` : undefined}
                  style={{ color: nameColor, fontSize: "var(--text-row-name)", fontFamily: "var(--chat-username-font, inherit)", fontWeight: "var(--chat-username-weight, 600)" as React.CSSProperties["fontWeight"], filter: "saturate(var(--chat-username-sat, 1))" }}>
                  {nameInner}
                </button>
              ) : (
                <span className="mx-text min-w-0 [overflow-wrap:anywhere]"
                  title={fromDiscord ? `${senderLabel} (via Discord)` : undefined}
                  style={{ color: nameColor, fontSize: "var(--text-row-name)", fontFamily: "var(--chat-username-font, inherit)", fontWeight: "var(--chat-username-weight, 600)" as React.CSSProperties["fontWeight"], filter: "saturate(var(--chat-username-sat, 1))" }}>
                  {nameInner}
                </span>
              )}
              {/* The Discord mark stays OUTSIDE the name's own element, which is the same as on that person's
                  site line (task 70 round 5); it is sized from the name. */}
              {fromDiscord && <NameMark platform="discord" fontSize="var(--text-row-name)" corner />}
            </span>
            {/* The day part hides on a narrow pane (globals.css [data-mx-pane="narrow"]);
                the full stamp stays the tooltip. */}
            <span className="mx-time tabular-nums" title={formatChatTime(ts, tsFormat, "community-header")} style={{ fontSize: "var(--text-row-meta)", fontFamily: "var(--chat-ts-font, inherit)", color: "var(--chat-ts-color, #71717a)" }}>
              {headerTime.day && <span className="mx-time-day">{headerTime.day} </span>}{headerTime.time}
            </span>
          </div>
        )}
        {/* A grouped row's time is also the text's tooltip, for a mouse in Compact /
            Bubbles (no gutter). Touch shows no tooltip: it cannot reach this time. */}
        {/* Text colour = Colours › Text colour. */}
        <div className="mx-text break-words" title={grouped ? shortTime : undefined} style={{ color: "var(--chat-text-color)", fontSize: "var(--text-row-body)", fontFamily: "var(--chat-font-family, inherit)", fontWeight: "var(--chat-font-weight, 400)" as React.CSSProperties["fontWeight"], lineHeight: "var(--chat-line-height, 1.4)" }}>
          {body}
          {isEdited && !redacted && showEdited && (
            // Community › "(edited)" tag: tap it for the original text.
            <button type="button" onClick={() => setShowOriginal((o) => !o)} onMouseDown={keepFocus}
              aria-expanded={showOriginal}
              className="text-muted hover:text-secondary ml-1 align-baseline cursor-pointer"
              style={{ fontSize: "var(--text-chat-xs)" }} title={showOriginal ? "Hide the original" : "Show the original"}>
              (edited)
            </button>
          )}
        </div>
        {isEdited && !redacted && showEdited && showOriginal && (
          <div className="mt-0.5 pl-2 border-l-2 border-control text-muted break-words" style={{ fontSize: "var(--text-chat-sm)" }}>
            <span className="text-muted">Original: </span>{originalText ? renderText(originalText, emotes) : <span className="italic">no text</span>}
          </div>
        )}
        {cards.map((url) => <LinkPreview key={url} url={url} />)}
        {threadCount > 0 && !redacted && (
          <button
            type="button"
            onClick={() => onOpenThread?.(ev)}
            disabled={!onOpenThread}
            title={onOpenThread ? "Open thread" : `Threads open in ${COMMUNITY}`}
            className={`mt-1 flex items-center gap-2 max-w-md rounded-md border px-2 py-1 transition-colors ${
              activeThreadRootId && activeThreadRootId === evId
                ? "bg-accent/15 border-accent/50 text-heading"
                : "bg-surface-1 border-edge text-body-dim hover:bg-surface-2"
            } ${onOpenThread ? "cursor-pointer" : "cursor-default"}`}
            style={{ fontSize: "var(--text-chat-sm)" }}
          >
            {lastReply ? (
              <Avatar mxcUrl={lrAvatar} name={lrSender ?? "?"} size="sm" />
            ) : (
              <span>💬</span>
            )}
            <span className="font-medium shrink-0" style={{ color: "var(--accent)" }}>
              {threadCount} {threadCount === 1 ? "reply" : "replies"}
            </span>
            {lrPreview && (
              <span className="text-muted truncate min-w-0">
                <span className="text-secondary">{lrSender !== null && <NickName name={lrSender} matrixId={lrSenderId} />}</span> {lrPreview}
              </span>
            )}
            {onOpenThread && <span className="text-muted shrink-0 ml-auto pl-1">›</span>}
          </button>
        )}
        {!redacted && <ReactionPills reactions={reactions} emotes={emotes} nameOf={nameOf} onToggle={toggleReaction} />}
        {onVote && !ev.isRedacted() && (
          <div className="mt-1.5 flex">
            <ForumVoteControl
              score={voteScore ?? 0}
              myVote={myVote}
              onVote={(dir) => onVote(ev, dir)}
              disabled={isOwn}
              size="sm"
            />
          </div>
        )}
        </div>
        </div>
        {failed && <NotSentLine onRetry={() => onRetry?.(ev)} onDelete={() => onDrop?.(ev)} />}
      </div>

      {overlays}

      {memberCard && (
        <MemberCard member={memberCard.member} room={room} x={memberCard.x} y={memberCard.y} side="right"
          color={nameColor}
          canMessage={!!onMessageUser && memberCard.member.userId !== myUserId}
          onMessage={() => { onMessageUser?.(memberCard.member.userId); setMemberCard(null); }}
          scopeRooms={moderationScope ? moderationScope() : [room]}
          myUserId={myUserId}
          onClose={() => setMemberCard(null)} />
      )}
    </div>
  );
}

// Memoized so a new event arriving (which re-renders the whole timeline) doesn't
// re-render every existing row. All props are referentially stable (callbacks are
// useCallback'd, emotes/userColors are cached hook values, MatrixEvent instances
// are reused by the SDK) except `reactions`, which aggregateReactions rebuilds
// each refresh — so we compare it by content signature.
type MatrixMessageRowProps = Parameters<typeof MatrixMessageRowImpl>[0];

function rowPropsEqual(a: MatrixMessageRowProps, b: MatrixMessageRowProps): boolean {
  if (
    a.ev !== b.ev ||
    a.room !== b.room ||
    a.myUserId !== b.myUserId ||
    a.emotes !== b.emotes ||
    a.ownColor !== b.ownColor ||
    a.userColors !== b.userColors ||
    a.onReply !== b.onReply ||
    a.onMention !== b.onMention ||
    a.onReact !== b.onReact ||
    a.onUnreact !== b.onUnreact ||
    a.onEdit !== b.onEdit ||
    a.onDelete !== b.onDelete ||
    a.onOpenThread !== b.onOpenThread ||
    a.onVote !== b.onVote ||
    a.activeThreadRootId !== b.activeThreadRootId ||
    a.hideThread !== b.hideThread ||
    a.tsFormat !== b.tsFormat ||
    a.tick !== b.tick ||
    a.threadCount !== b.threadCount ||
    a.lastReply !== b.lastReply ||
    a.editedContent !== b.editedContent ||
    a.grouped !== b.grouped ||
    a.voteScore !== b.voteScore ||
    a.myVote !== b.myVote ||
    a.bodyOverride !== b.bodyOverride ||
    a.pinned !== b.pinned ||
    a.onTogglePin !== b.onTogglePin ||
    a.highlighted !== b.highlighted ||
    a.mentioned !== b.mentioned ||
    a.onMessageUser !== b.onMessageUser ||
    a.moderationScope !== b.moderationScope ||
    a.groupEnd !== b.groupEnd ||
    a.alt !== b.alt ||
    a.looks !== b.looks ||
    a.avatarStep !== b.avatarStep ||
    a.gutterAvatar !== b.gutterAvatar ||
    a.showEdited !== b.showEdited ||
    a.echo !== b.echo ||
    a.onRetry !== b.onRetry ||
    a.onDrop !== b.onDrop ||
    a.onJumpToReply !== b.onJumpToReply ||
    a.lock !== b.lock ||
    a.redacted !== b.redacted
  ) {
    return false;
  }
  const ra = a.reactions ?? EMPTY_REACTIONS;
  const rb = b.reactions ?? EMPTY_REACTIONS;
  if (ra === rb) return true;
  if (ra.length !== rb.length) return false;
  for (let i = 0; i < ra.length; i++) {
    const x = ra[i], y = rb[i];
    if (!x || !y) return false;
    if (x.key !== y.key || x.count !== y.count || x.mine !== y.mine || x.mxc !== y.mxc) {
      return false;
    }
    if (x.senders !== y.senders && (x.senders.length !== y.senders.length || x.senders.some((id, j) => id !== y.senders[j]))) {
      return false;
    }
  }
  return true;
}

export const MatrixMessageRow = memo(MatrixMessageRowImpl, rowPropsEqual);

