"use client";

import { useMemo, type ReactNode } from "react";
import { Avatar } from "@/app/components/Avatar";
import { LinkPreview } from "@/app/components/LinkPreview";
import { ForumVoteControl } from "@/app/components/ForumVoteControl";
import { messageBody, rowPreviewCards, MediaBody, ReactionPills, useRowMenus } from "@/app/components/messageRowParts";
import { sanitizeMatrixHtml } from "@/app/lib/matrixHtml";
import { shortWhen } from "@/app/lib/textFormat";
import { senderLabel } from "@/app/lib/discordSender";
import { usernameColor } from "@/app/lib/avatarColor";
import { useWantUserStyles } from "@/app/lib/useUserColors";
import { stripReplyFallback } from "@/app/lib/stripReplyFallback";
import { mediaKindLabel } from "@/app/lib/mediaKind";
import { attachmentCaption } from "@/app/lib/mediaInfo";
import { isTrustedBridgeAccount } from "@/app/lib/bridgeTrust";
import { matrixServerName } from "@/app/lib/matrixConfig";
import { keepFocus, keepFocusCoarse } from "@/app/lib/keepFocus";
import { copyText } from "@/app/lib/clipboard";
import { useSetting } from "@/app/lib/useSetting";
import { useAdminNickname, NickName } from "@/app/lib/adminNicknames";
import { useUserLooks } from "@/app/lib/useUserLooks";
import { lookAvatar, personIdOf } from "@/app/lib/userStyleStore";
import { withoutStaffBadges } from "@/app/lib/puppetAlias";
import { useBadges, badgesForMatrixId } from "@/app/lib/BadgesContext";
import { NameMark } from "@/app/components/PlatformIcon";
import type { EmoteMap } from "@/app/lib/useEmotes";
import type { ReactionExtra } from "@/app/lib/matrixReactions";
import type { ForumMessageParts } from "@/app/lib/forumModel";
import { canDelete, canEdit, canVote, type ForumViewer } from "@/app/lib/forumPermissions";

// One post body or one comment in the Forums tab, drawn with the community row's own parts
// (messageRowParts.tsx: the body, the pills, the bar / ⋯ menu / long-press sheet / picker) from
// the server's read of the forum room — so a signed-out reader sees exactly what a member sees.
// What a viewer may DO arrives as callbacks; the tab turns a signed-out tap into "Sign in to …".

export type ForumMsg = ForumMessageParts & {
  id: string;
  sender: string;
  senderName: string;
  senderAvatar: string | null;
  ts: number;
  removed?: boolean;
  score: number;
  myVote: -1 | 1 | null;
};

/** The comment this one answers, as its quote line shows it. */
export type ForumQuote = { senderId: string; senderName: string; text: string } | "missing";

export type ForumActs = {
  react: (m: ForumMsg, key: string, extra?: ReactionExtra) => void;
  unreact: (m: ForumMsg, reactionId: string) => void;
  reply?: (m: ForumMsg) => void;
  edit: (m: ForumMsg) => void;
  remove: (m: ForumMsg) => void;
  vote: (m: ForumMsg, dir: -1 | 1) => void;
};

export function ForumAuthor({ sender, name, avatar, ts, userColors }: {
  sender: string; name: string; avatar: string | null; ts: number; userColors: Record<string, string>;
}) {
  useWantUserStyles([sender]);
  const looks = useUserLooks();
  const badgeState = useBadges();
  const { label: bridged, fromDiscord } = senderLabel(name, sender);
  // A Discord line whose person linked that account and shows their links wears the person, as a
  // room's row does (ADR 0158): their site name, nickname and badges without the staff ones.
  const personId = personIdOf(looks, sender);
  const label = looks[sender]?.n ?? bridged;
  const shownAvatar = lookAvatar(looks, sender, avatar, () => null);
  const badges = personId !== sender
    ? withoutStaffBadges(badgesForMatrixId(badgeState, personId), badgeState.modBadgeId)
    : badgesForMatrixId(badgeState, sender);
  return (
    <div className="flex items-center gap-1.5 min-w-0" style={{ fontSize: "var(--text-row-label)" }}>
      {/* Wears the name → wears the picture (userStyleStore lookAvatar: the ONE decision, task 70 round 5). */}
      <Avatar mxcUrl={shownAvatar} name={label} size="sm" />
      {badges.map((b) => (
        <img key={b.id} src={b.imageUrl} alt={b.name} title={b.name} className="inline-block shrink-0" style={{ height: "1.1em", width: "auto" }} />
      ))}
      {/* The name and its Discord mark, no gap between them: the mark sits in the name's upper-right
          corner as in a room's row (NameMark `corner`, task 84). */}
      <span className="flex min-w-0 items-baseline">
        <span className="font-medium truncate" style={{ color: userColors[sender] || usernameColor(label) }}
          title={fromDiscord ? `${label} (via Discord)` : undefined}>
          <NickName name={label} matrixId={personId} />
        </span>
        {fromDiscord && <NameMark platform="discord" corner />}
      </span>
      <span className="text-muted shrink-0">· {shortWhen(ts)}</span>
    </div>
  );
}

function QuoteLine({ quote }: { quote: ForumQuote }) {
  const looks = useUserLooks();
  const quoted = quote === "missing" ? null : quote.senderId;
  useWantUserStyles(quoted ? [quoted] : []);
  const nick = useAdminNickname({ matrixId: quoted ? personIdOf(looks, quoted) : null });
  const style = { fontSize: "var(--text-chat-xs)" };
  if (quote === "missing") {
    return <div data-quote="" className="mb-1 pl-2 border-l-2 border-control text-muted italic truncate" style={style}>Reply to a deleted comment</div>;
  }
  const label = looks[quote.senderId]?.n ?? senderLabel(quote.senderName, quote.senderId).label;
  return (
    <div data-quote="" className="mb-1 flex min-w-0 gap-1.5 pl-2 border-l-2 border-control text-muted leading-snug" style={style}>
      <span className="shrink-0 max-w-[50%] truncate text-secondary font-medium">{nick ?? label}</span>
      <span className="truncate">{quote.text}</span>
    </div>
  );
}

export function ForumMessage({ kind, msg, quote, viewer, emotes, acts, bodyOverride, head }: {
  kind: "post" | "comment";
  msg: ForumMsg;
  quote: ForumQuote | null;
  viewer: ForumViewer;
  emotes: EmoteMap;
  acts: ForumActs;
  /** A post: its words without the title and #tags. */
  bodyOverride?: string;
  /** Above the body: the comment's author line (a post shows its own above the title). */
  head?: ReactNode;
}) {
  const showEdited = useSetting("chatStyle_mxEditedTag") !== "0";
  const content = msg.content;
  const evType = content.msgtype === undefined && typeof content.url === "string" ? "m.sticker" : "m.room.message";
  const { label, fromDiscord } = senderLabel(msg.senderName, msg.sender);
  const formatted = bodyOverride === undefined && content.format === "org.matrix.custom.html" && typeof content.formatted_body === "string"
    ? content.formatted_body : null;
  // formatted_body is hostile input from any signed-in account: sanitizeMatrixHtml is what makes
  // it safe to render (MatrixMessageRow says why). Memoised on the markup itself.
  const htmlTree = useMemo(() => (formatted === null ? null : sanitizeMatrixHtml(formatted)), [formatted]);
  // The server already cut a reply's quote fallback (forumReader.ts rowContent); stripping again is harmless.
  const built = messageBody({
    evType, content, dc: content, senderId: msg.sender, senderLabel: label, shownLabel: label, fromDiscord,
    bodyOverride, stripReply: !!quote, htmlTree, emotes,
  });
  const { previewUrls, rawBodyText } = built;
  // Signed out, a site account's picture or file is not served (forumReader.ts, THE RULE: the site
  // cannot prove who uploaded it): say so in its place, keep its caption.
  const kind0 = mediaKindLabel(evType, content.msgtype);
  const locked = !viewer.matrixId && !!kind0 && !isTrustedBridgeAccount(msg.sender, matrixServerName());
  const caption = locked ? (bodyOverride?.trim() || attachmentCaption(content.body, content.filename)) : null;
  const body = locked ? (
    <>
      <span data-media-locked="" className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-2 px-2.5 py-1.5 text-muted" style={{ fontSize: "var(--text-row-label)" }}>
        {kind0} · <a href="/auth/signin" className="text-accent hover:underline">Sign in to see it</a>
      </span>
      {caption && <div className="mt-1.5">{caption}</div>}
    </>
  ) : built.body;
  const cards = rowPreviewCards(previewUrls, { fromDiscord, msgtype: content.msgtype, htmlTree });
  // Who reacted is not in the public model (forumJoins.ts): a pill lists no one.
  const nameOf = (id: string) => senderLabel(id.replace(/^@/, "").replace(/:.*$/, ""), id).label;
  const mayEdit = canEdit(viewer, msg);
  const mayDelete = canDelete(viewer, msg);
  const { rowRef, rowProps, bar, overlays, toggleReaction } = useRowMenus({
    reactions: msg.reactions, emotes, nameOf,
    onReact: (key, extra) => acts.react(msg, key, extra),
    onUnreact: (id) => acts.unreact(msg, id),
    onReply: acts.reply ? () => acts.reply?.(msg) : undefined,
    menuCtx: (_at, openPicker) => ({
      onReact: openPicker,
      onReply: acts.reply ? () => acts.reply?.(msg) : undefined,
      onEdit: mayEdit ? () => acts.edit(msg) : undefined,
      onCopy: () => void copyText(rawBodyText),
      onDelete: mayDelete ? () => acts.remove(msg) : undefined,
    }),
    echo: "sent",
    redacted: false,
  });

  return (
    <div
      ref={rowRef}
      data-forum-message={msg.id}
      className="group relative touch-no-select rounded-md"
      onMouseDown={keepFocusCoarse}
      {...rowProps}
    >
      {bar}
      {quote && <QuoteLine quote={quote} />}
      {head}
      <div className={`[overflow-wrap:anywhere] ${htmlTree ? "matrix-html" : "whitespace-pre-wrap"}`}>
        {body}
        {/* The mark only: the words an edit replaced are not public (the Community pane shows them to
            a member through their own session). */}
        {msg.edited && showEdited && (
          <span data-edited="" className="text-muted ml-1 align-baseline" style={{ fontSize: "var(--text-chat-xs)" }}>(edited)</span>
        )}
      </div>
      {msg.attachments.map((a) => (
        <div key={a.id} data-attachment={a.id} className="mt-1.5">
          <MediaBody evType={a.content.msgtype === undefined ? "m.sticker" : "m.room.message"} content={a.content} emotes={emotes} />
        </div>
      ))}
      {cards.map((url) => <LinkPreview key={url} url={url} />)}
      {/* One line under the words, as a Reddit comment's: the votes, Reply, then the reactions. */}
      {!msg.removed && (
        <div data-forum-footer="" className="mt-1 flex flex-wrap items-center gap-1.5">
          <ForumVoteControl score={msg.score} myVote={msg.myVote} onVote={(dir) => acts.vote(msg, dir)}
            disabled={!!viewer.matrixId && !canVote(viewer, msg)} size="sm" />
          {kind === "comment" && acts.reply && (
            <button type="button" onClick={() => acts.reply?.(msg)} onMouseDown={keepFocus}
              className="inline-flex items-center min-h-6 px-1.5 rounded-md text-muted hover:text-strong hover:bg-surface-2"
              style={{ fontSize: "var(--text-row-label)" }}>
              Reply
            </button>
          )}
          <ReactionPills reactions={msg.reactions} emotes={emotes} nameOf={nameOf} onToggle={toggleReaction} className="contents" />
        </div>
      )}
      {overlays}
    </div>
  );
}

/** The comment a reply answers, found in the thread; "missing" when it was deleted. */
export function quoteFor(replyTo: string | null, byId: Map<string, { sender: string; senderName: string; body: string }>, rootId: string): ForumQuote | null {
  if (!replyTo || replyTo === rootId) return null;
  const t = byId.get(replyTo);
  if (!t) return "missing";
  return { senderId: t.sender, senderName: t.senderName, text: stripReplyFallback(t.body).trim().split("\n")[0] ?? "" };
}
