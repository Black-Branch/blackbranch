"use client";

// The community row's parts that do not need the Matrix client, shared by MatrixMessageRow (a live
// room) and the Forums tab (the server's read of the forum room, and anyone signed out): how a
// message's content becomes what a person sees, its reaction pills, and its menus (the desktop
// hover bar and ⋯ menu, the phone's long-press sheet, the reaction picker). One set — a fix here
// reaches both. No SDK value import: the Forums tab's static graph must not reach the SDK
// (matrixSdkGraph.test.ts).

import { useCallback, useRef, useState, type ReactNode } from "react";
import { Smiley, Chats } from "@phosphor-icons/react/dist/ssr";
import { renderText } from "@/app/lib/renderText";
import { useLongPress } from "@/app/lib/useLongPress";
import { useOutsideClick } from "@/app/lib/useOutsideClick";
import { useExclusiveOpen, claimExclusive } from "@/app/lib/exclusiveOpen";
import { keepFocus } from "@/app/lib/keepFocus";
import type { EmoteMap } from "@/app/lib/useEmotes";
import type { ReactionAgg, ReactionExtra } from "@/app/lib/matrixReactions";
import { extractUrls, uniqueUrls } from "@/app/lib/textFormat";
import { NameMark } from "@/app/components/PlatformIcon";
import { stripReplyFallback } from "@/app/lib/stripReplyFallback";
import { treeHrefs, treeText, treeWithoutLeadingQuote, treeHasEmbed, type MxNode } from "@/app/lib/matrixHtml";
import { previewCandidates } from "@/app/lib/linkPreviewLimits";
import { MatrixHtml } from "./MatrixHtml";
import { ReactionKey, ReactionPicker, getRecentReactions, saveRecentReaction } from "./ReactionPicker";
import { MsgContextMenu } from "./MsgContextMenu";
import { msgMenuItems, type MsgMenuCtx } from "./msgMenuItems";
import { MessageSheet, type MessageSheetView } from "./MessageSheet";
import { MatrixImage, MatrixFile, MatrixVideo, MatrixAudio, MatrixBridgedGif } from "./MatrixAttachments";
import { bridgedGif } from "@/app/lib/bridgedGif";
import { matrixGif } from "@/app/lib/matrixGif";
import { MatrixGifBox } from "@/app/lib/chatGifs";
import { attachmentCaption } from "@/app/lib/mediaInfo";
import { PollStartCard } from "./PollStartCard";
import { isPollStartType, textOf } from "@/app/lib/pollStart";
import type { EchoState } from "@/app/lib/localEcho";

/**
 * The text sent with a picture, video, audio or file, under it. Its own
 * component: reading `content` through a call in the row's render would make
 * the compiler drop the row's memo.
 */
function Caption({ content, emotes }: { content: Record<string, unknown>; emotes: EmoteMap }) {
  const text = attachmentCaption(content.body, content.filename);
  return text ? <div data-caption="" className="mt-1.5">{renderText(text, emotes)}</div> : null;
}

/** A media event's own picture/player/file, and its caption. */
export function MediaBody({ evType, content, emotes, desc }: { evType: string; content: Record<string, unknown>; emotes: EmoteMap; desc?: string }) {
  if (evType === "m.sticker" || content.msgtype === "m.image") {
    return (
      <>
        <MatrixImage content={content} />
        {desc ? <div className="mt-1.5">{renderText(desc, emotes)}</div> : <Caption content={content} emotes={emotes} />}
      </>
    );
  }
  return (
    <>
      {content.msgtype === "m.video" ? <MatrixVideo content={content} />
        : content.msgtype === "m.audio" ? <MatrixAudio content={content} />
        : <MatrixFile content={content} />}
      <Caption content={content} emotes={emotes} />
    </>
  );
}

const isMediaType = (evType: string, msgtype: unknown) =>
  evType === "m.sticker" || msgtype === "m.image" || msgtype === "m.video" || msgtype === "m.audio" || msgtype === "m.file";

/**
 * What a (not deleted, readable) message shows, the link cards it may get and its copyable text.
 * `content` is the event's own content (media is never edited in place); `dc` is what to show for
 * the words — the newest edit's m.new_content when there is one. `htmlTree` is the SANITIZED
 * formatted body (sanitizeMatrixHtml), memoised by the caller.
 */
export function messageBody(a: {
  evType: string;
  content: Record<string, unknown>;
  dc: Record<string, unknown>;
  senderId: string;
  senderLabel: string;
  shownLabel: string;
  fromDiscord: boolean;
  /** Forum post root: plain text in place of the body (it holds the title and #tags). */
  bodyOverride?: string;
  stripReply: boolean;
  htmlTree: { nodes: MxNode[]; truncated: boolean } | null;
  emotes: EmoteMap;
}): { body: ReactNode; previewUrls: string[]; rawBodyText: string } {
  const { evType, content, dc, emotes, bodyOverride } = a;
  if (isPollStartType(evType)) {
    // A poll from another Matrix app: read-only until voting is built here.
    return { body: <PollStartCard content={content} />, previewUrls: [], rawBodyText: textOf(content) ?? "" };
  }
  if (isMediaType(evType, content.msgtype)) {
    // Forum image post: show the image, then its description (bodyOverride) below
    // so the post's prose + links render in the thread view. Otherwise the
    // caption, when the sender wrote one (`body` beside a different `filename`).
    const isImage = evType === "m.sticker" || content.msgtype === "m.image";
    const desc = isImage ? (bodyOverride?.trim() ?? "") : "";
    return {
      body: <MediaBody evType={evType} content={content} emotes={emotes} desc={desc} />,
      // A caption's links get the card a plain line gets (under the media + caption).
      previewUrls: extractUrls(desc || (attachmentCaption(content.body, content.filename) ?? "")),
      rawBodyText: (content.body as string) ?? "",
    };
  }
  if (dc.msgtype === "m.emote") {
    const src = (dc.body as string) ?? "";
    const emoteBody = a.stripReply ? stripReplyFallback(src) : src;
    return {
      body: (
        <span className="text-secondary italic">
          <span className="min-w-0 [overflow-wrap:anywhere]" title={a.fromDiscord ? `${a.senderLabel} (via Discord)` : undefined}>
            * {a.shownLabel}
            {a.fromDiscord && <NameMark platform="discord" corner />}
          </span>{" "}
          {renderText(emoteBody, emotes)}
        </span>
      ),
      previewUrls: [],
      rawBodyText: emoteBody,
    };
  }
  // A few string checks: cheap enough for every render.
  const sent = matrixGif(dc);
  if (sent) {
    // A GIF sent from the site's composer: drawn from its field. The body is its address, so no card.
    const text = renderText(sent.url, emotes);
    return { body: <span><MatrixGifBox gif={sent} text={text} /></span>, previewUrls: [], rawBodyText: sent.url };
  }
  const gif = bridgedGif({ msgtype: dc.msgtype, body: dc.body, format: dc.format, formatted_body: dc.formatted_body }, a.senderId);
  if (gif) {
    // A Discord GIF the bridge sent as a link: shown as the GIF. It IS the embed, so no card.
    return { body: <MatrixBridgedGif gif={gif} />, previewUrls: [], rawBodyText: gif.title };
  }
  if (a.htmlTree) {
    // The reply fallback is stripped STRUCTURALLY here — the sanitizer drops the
    // whole <mx-reply> element — so stripReplyFallback is not needed on this path.
    // Preview candidates are the tree's real anchors PLUS bare URLs in the
    // rendered text (wordsToHtml escapes a bare URL as plain text, never an <a>) — after a quote the
    // message opens with: those links are someone else's (a reply's quote of a post the bridge
    // never copied).
    const own = treeWithoutLeadingQuote(a.htmlTree.nodes);
    return {
      body: <span><MatrixHtml nodes={a.htmlTree.nodes} truncated={a.htmlTree.truncated} emotes={emotes} /></span>,
      previewUrls: uniqueUrls([...treeHrefs(own), ...extractUrls(treeText(own))]),
      rawBodyText: treeText(a.htmlTree.nodes),
    };
  }
  const src = bodyOverride !== undefined ? bodyOverride : (dc.body as string) ?? "";
  const rawBody = a.stripReply && bodyOverride === undefined ? stripReplyFallback(src) : src;
  // Cards only for the author's own links: a leading "> " quote (a reply fallback, with or without
  // a reply relation) is someone else's.
  return { body: <span>{renderText(rawBody, emotes)}</span>, previewUrls: extractUrls(stripReplyFallback(rawBody)), rawBodyText: rawBody };
}

/** The link cards a row draws: the message's own preview links (never a quoted one — messageBody),
 *  de-duplicated and capped (linkPreviewLimits.ts), and none when a bridge ghost's event carries a
 *  mautrix-style Discord embed. The bridge's own unfurl notice (OOYE) is one <blockquote>, so it
 *  draws none by the quote rule. Both message rows (MatrixMessageRow, forum/ForumMessage) take
 *  their cards from here. */
export function rowPreviewCards(previewUrls: string[], a: { fromDiscord: boolean; htmlTree: { nodes: MxNode[] } | null }): string[] {
  const unfurl = a.fromDiscord && !!a.htmlTree && treeHasEmbed(a.htmlTree.nodes);
  return previewCandidates(previewUrls, unfurl);
}

/** A reaction pill's tooltip: the first ten names, then how many more. */
function reactorsTitle(names: string[]): string {
  const shown = names.slice(0, 10).join(", ");
  return names.length > 10 ? `${shown} and ${names.length - 10} more` : shown;
}

/** The pills under a message: each key, its count, who (the tooltip), and the viewer's own lit. */
export function ReactionPills({ reactions, emotes, nameOf, onToggle, className = "flex flex-wrap gap-1 mt-1" }: {
  reactions: ReactionAgg[];
  emotes: EmoteMap;
  nameOf: (id: string) => string;
  onToggle: (key: string) => void;
  /** The wrapper: a row of its own under a message (the default), or `contents` inside a caller's row. */
  className?: string;
}) {
  if (reactions.length === 0) return null;
  return (
    <div className={className}>
      {reactions.map((r) => (
        <button
          key={r.key}
          type="button"
          data-reaction-key={r.key}
          onClick={() => onToggle(r.key)}
          aria-pressed={!!r.mine}
          aria-label={`${r.key}, ${r.count}. ${r.mine ? "Remove your reaction" : "React"}`}
          // Who reacted (a phone holds the pill for the full list, MessageSheet).
          title={reactorsTitle(r.senders.map(nameOf))}
          className={`flex items-center gap-1 rounded-full border px-2 py-0.5 leading-none transition-colors ${
            r.mine
              ? "bg-accent/20 border-accent/50 text-heading"
              : "bg-surface-1 border-edge text-body-dim hover:bg-surface-2"
          }`}
          // Community › Reaction size: × --mx-react-scale (normal = 1).
          style={{ fontSize: "calc(var(--text-chat-sm) * var(--mx-react-scale, 1))" }}
        >
          <ReactionKey k={r.key} emotes={emotes} size="1.05em" mxc={r.mxc} />
          <span className="tabular-nums">{r.count}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * A row's menus: the hover bar (desktop), the ⋯ context menu, the long-press sheet (phone) and the
 * reaction picker, with the toggle a pill or a quick reaction runs. ONE menu open app-wide
 * (exclusiveOpen.ts). The caller spreads `rowProps` on the row and renders `bar` and `overlays`.
 */
export function useRowMenus({
  reactions, emotes, nameOf, onReact, onUnreact, onReply, onThread, menuCtx, echo, redacted,
}: {
  reactions: ReactionAgg[];
  emotes: EmoteMap;
  nameOf: (id: string) => string;
  onReact?: (key: string, extra?: ReactionExtra) => void;
  onUnreact?: (reactionEventId: string) => void;
  /** The bar's ↩ button (absent: none). */
  onReply?: () => void;
  /** The bar's thread button (absent: none). */
  onThread?: () => void;
  /** What the ⋯ menu and the sheet offer; `at` anchors the picker the React item opens. */
  menuCtx: (at: { x: number; y: number }, openPicker: () => void) => MsgMenuCtx;
  echo: EchoState;
  redacted: boolean;
}) {
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [reactAnchor, setReactAnchor] = useState<{ x: number; y: number } | null>(null);
  // The toolbar is a hover (and keyboard) surface only — the `(hover: hover)` gate in globals.css.
  // A long press opens the phone's ONE sheet instead (`sheet`), never the toolbar as well.
  const [barOpen, setBarOpen] = useState(false);
  const [sheet, setSheet] = useState<{ view: MessageSheetView; x: number; y: number } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const closeBar = useCallback(() => setBarOpen(false), []);
  const closeSheet = useCallback(() => setSheet(null), []);
  const closeMenus = useCallback(() => { setBarOpen(false); setSheet(null); }, []);
  // ONE menu open app-wide — see exclusiveOpen.ts. Dismissal events cannot
  // carry this: a long press swallows its own touchend, so the previously
  // open row never saw a mousedown to close on.
  const owner = useExclusiveOpen(barOpen || sheet !== null, closeMenus);
  // The pile a press started on (its key), or null for the message itself.
  const pressedPile = useRef<string | null>(null);
  // Claim BEFORE flipping open: any other open row is already closing, and
  // this row cannot tell itself to close because it has not subscribed yet.
  const handleLongPress = useCallback((pos: { x: number; y: number }) => {
    const key = pressedPile.current;
    claimExclusive(owner); setSheet({ view: key ? { kind: "reactions", key } : { kind: "actions" }, ...pos });
  }, [owner]);
  const longPress = useLongPress(handleLongPress);
  // Touches inside this row's portals (the sheet, the picker, the card) bubble here through React;
  // only a press on the row itself is the row's long press.
  const onRowTouchStart = (e: React.TouchEvent) => {
    const t = e.target as Element;
    if (!rowRef.current?.contains(t)) return;
    pressedPile.current = t.closest?.("[data-reaction-key]")?.getAttribute("data-reaction-key") ?? null;
    longPress.onTouchStart(e);
  };
  useOutsideClick(barRef, closeBar, { enabled: barOpen, escape: true, touch: false });

  // Toggle: if I already reacted with this key, redact it; otherwise add it.
  // A bridged custom-emoji pile is sent as its mxc (the only key the bridge
  // relays to Discord) with the shortcode alongside, so both spellings fold.
  const toggleReaction = (key: string) => {
    const existing = reactions.find((r) => r.key === key);
    if (existing?.mine) onUnreact?.(existing.mine);
    else if (existing?.mxc && /^:[A-Za-z0-9_~-]+:$/.test(key)) onReact?.(key, { mxc: existing.mxc, shortcode: key });
    else onReact?.(key);
  };
  const myKeys = new Set(reactions.filter((r) => r.mine).map((r) => r.key));
  // The viewer's three quick reactions (most used, then the curated defaults) — the bar's left end
  // and the sheet's top row. A use is counted when it adds, never when it takes one off.
  const recentReacts = onReact ? getRecentReactions() : [];
  const quickReact = (k: string) => { if (!myKeys.has(k)) saveRecentReaction(k); toggleReaction(k); };
  const failed = echo === "failed";
  const ctx = (at: { x: number; y: number }) => menuCtx(at, () => setReactAnchor(at));

  const bar = (onReply || onReact) && !redacted && !failed ? (
    <div
      ref={barRef}
      data-open={barOpen || undefined}
      // Reactions are repeatable/toggleable like votes, so the bar must
      // survive them — no blanket close on the container (see ChatMessage).
      onMouseDown={keepFocus}
      className="row-actions absolute right-3 -top-2.5 gap-0.5 rounded-lg px-1 py-1 z-10 glyph-text">
      {recentReacts.map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => quickReact(k)}
          // keepFocus on every button: reacting or replying must not drop the soft keyboard.
          onMouseDown={keepFocus}
          title={`React with ${k}`}
          className="w-8 h-8 flex items-center justify-center rounded hover:bg-surface-3 transition-colors"
        >
          <ReactionKey k={k} emotes={emotes} size="1.15rem" />
        </button>
      ))}
      {recentReacts.length > 0 && <span className="w-px h-5 bg-surface-3 mx-0.5 shrink-0" />}
      {/* Safe under keepFocus carve-out 1: the picker's search box is not
          autofocused, so this press is not handing focus to an input. */}
      {onReact && (
        <button type="button" onClick={(e) => setReactAnchor({ x: e.clientX, y: e.clientY })} title="React"
          onMouseDown={keepFocus}
          className="w-8 h-8 flex items-center justify-center rounded text-body-dim hover:text-strong hover:bg-surface-3 transition-colors">
          <Smiley size={17} weight="bold" />
        </button>
      )}
      {onReply && (
        <button type="button" onClick={() => { onReply(); closeBar(); }} title="Reply"
          onMouseDown={keepFocus}
          className="w-8 h-8 flex items-center justify-center rounded text-base text-body-dim hover:text-strong hover:bg-surface-3 transition-colors">
          ↩
        </button>
      )}
      {onThread && (
        <button type="button" onClick={() => { onThread(); closeBar(); }} title="Reply in thread"
          onMouseDown={keepFocus}
          className="w-8 h-8 flex items-center justify-center rounded text-body-dim hover:text-strong hover:bg-surface-3 transition-colors">
          <Chats size={16} weight="bold" />
        </button>
      )}
      <button type="button" onClick={(e) => {
          // A keyboard activation (click detail 0) carries clientX/Y 0,0 —
          // anchor to the button instead of the screen corner, and HOLD the
          // bar open so the menu's focus return has a visible target
          // (contextMenuKeyboard.test.ts).
          const r = e.currentTarget.getBoundingClientRect();
          setCtxMenu(e.detail === 0 ? { x: r.left, y: r.bottom } : { x: e.clientX, y: e.clientY });
          if (e.detail === 0) setBarOpen(true); else closeBar();
        }} title="More"
        onMouseDown={keepFocus}
        className="w-8 h-8 flex items-center justify-center rounded text-lg text-body-dim hover:text-strong hover:bg-surface-3 transition-colors">
        ⋯
      </button>
    </div>
  ) : null;

  const overlays = (
    <>
      {ctxMenu && (
        <MsgContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          {...ctx({ x: ctxMenu.x, y: ctxMenu.y })}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {sheet && !redacted && (
        <MessageSheet
          open
          onClose={closeSheet}
          view={sheet.view}
          quickReactions={onReact && !failed && echo === "sent" ? recentReacts : []}
          activeKeys={myKeys}
          onReact={quickReact}
          onMore={() => { setReactAnchor({ x: sheet.x, y: sheet.y }); setSheet(null); }}
          items={msgMenuItems(ctx({ x: sheet.x, y: sheet.y }), echo)}
          reactions={reactions}
          nameOf={nameOf}
          emotes={emotes}
        />
      )}
      {reactAnchor && onReact && (
        <ReactionPicker
          x={reactAnchor.x}
          y={reactAnchor.y}
          emotes={emotes}
          onPick={(key) => toggleReaction(key)}
          onClose={() => setReactAnchor(null)}
        />
      )}
    </>
  );

  return {
    rowRef,
    rowProps: { ...longPress, onTouchStart: onRowTouchStart },
    bar,
    overlays,
    toggleReaction,
  };
}
