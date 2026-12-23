"use client";
// The chat panel's Replay tab: the past stream's chat up to the replay's moment, drawn by the live
// chat's own row, read-only (no reply, vote, pin, report or moderation), each line with its time
// into the stream. It follows the replay both ways (useReplayChat) and stays at the newest line
// unless the viewer scrolled up, as live chat does (useAnchoredChat). The strip at the top: the
// stream's date and the moment. The foot: back to the Live tab.
import type { PastStream } from "@/app/lib/pastStreams";
import type { EmoteMap } from "@/app/lib/useEmotes";
import { chatKey } from "@/app/lib/chatSeed";
import { clock } from "@/app/lib/pastStreamTimeline";
import { momentOf } from "@/app/lib/replayChat";
import { useReplayChat } from "@/app/lib/useReplayChat";
import { useReplayT } from "@/app/lib/replayState";
import { useAnchoredChat } from "@/app/lib/useAnchoredChat";
import { useClientValue } from "@/app/lib/useClientState";
import { PausedPill } from "@/app/components/PausedPill";
import { useMemo } from "react";
import { useShownMessages } from "@/app/lib/useShownMessages";
import { useBehaviorLists } from "@/app/lib/behaviorStore";
import { useSetting } from "@/app/lib/useSetting";
import { useShowGifs } from "@/app/lib/chatGifs";
import { useOwnPublicIds } from "@/app/lib/ownIdentity";
import { useChatRowDerivations } from "@/app/lib/useChatRowDerivations";
import ChatMessage from "./ChatMessage";

export function ReplayChat({ stream, emotes, stillEmotes = false, userId = null, ownColor = null, showMatrixName = false, onLiveChat }: {
  stream: PastStream;
  emotes: EmoteMap;
  stillEmotes?: boolean;
  /** The viewer, as the live list knows them: their own lines, mentions of them and their colour. */
  userId?: string | null;
  ownColor?: string | null;
  showMatrixName?: boolean;
  /** The foot's one control: the Live tab. */
  onLiveChat: () => void;
}) {
  const t = useReplayT();
  // What the viewer hid (people, and bots under Hide bots) is dropped before the list is drawn or
  // counted, as in live chat; swears are masked and a hidden person's quoted words go.
  const lines = useShownMessages(useReplayChat(stream.streamId, stream.zero, t));
  const lists = useBehaviorLists();
  const hiddenNames = useMemo(() => new Set(lists.hidden.map((h) => h.name.toLowerCase())), [lists]);
  const maskSwears = useSetting("chatStyle_profanityFilter") === "1";
  // GIFs under the live chat's one rule (the room's mode and the viewer's Show GIFs): a GIF is an
  // image the line already carries, so drawing one asks no GIF service anything.
  const showGifs = useShowGifs();
  const ownIds = useOwnPublicIds();
  const { scrollRef, contentRef, anchored, rendered, queued, anchorToBottom, onScroll } = useAnchoredChat({ items: lines, getKey: chatKey });
  // The live list's own row derivations: grouping under one name, mentions and highlight words,
  // the viewer's own lines and colour, and the names a mention is drawn in.
  const { rows, directory } = useChatRowDerivations({ messages: lines, rendered, userId, ownIds, ownColor, words: lists.words });
  // The viewer's own date; the server render (no viewer clock) says UTC until hydration.
  const dayIn = (timeZone?: string) => new Date(stream.startedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
  const day = useClientValue(() => dayIn(), dayIn("UTC"));
  return (
    <div className="relative flex flex-col flex-1 min-h-0 min-w-0" data-replay-chat="" style={{ background: "var(--panel-tint-body)" }}>
      <div className="flex items-center justify-between px-3 py-1 text-xs text-muted border-b border-edge tabular-nums shrink-0">
        <span>{day}</span>
        <span data-replay-chat-t="">{clock(t)}</span>
      </div>
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          // A column, so the lines sit at the bottom while they are fewer than the area holds.
          className={`chat-scroll-layer flex-1 flex flex-col overflow-y-auto overflow-x-clip overscroll-y-contain pt-1 pb-2 no-scrollbar ${
            anchored ? "[overflow-anchor:none]" : "[overflow-anchor:auto]"
          }`}
        >
          <div ref={contentRef} className="mt-auto flex flex-col" role="log" aria-label="Replay chat messages">
            {rows.map((row) => (
              <ChatMessage
                key={chatKey(row.msg)}
                msg={row.msg}
                emotes={emotes}
                compact={row.compact}
                stillEmotes={stillEmotes}
                showMatrixName={showMatrixName}
                highlight={row.highlight}
                wordHighlight={row.wordHighlight}
                own={row.isOwn || row.isOwnStream}
                maskSwears={maskSwears}
                quoteHidden={!!row.msg.reply_to_username && hiddenNames.has(row.msg.reply_to_username.toLowerCase())}
                directory={directory}
                showGifs={showGifs}
                readOnly
                time={clock(momentOf(row.msg, stream.zero))}
              />
            ))}
          </div>
        </div>
        {!anchored && <PausedPill queued={queued} onClick={anchorToBottom} />}
      </div>
      <div className="shrink-0 p-2">
        <button
          type="button"
          onClick={onLiveChat}
          className="w-full rounded border border-edge py-2 text-sm text-body hover:bg-surface-3 transition-colors"
        >
          Live chat
        </button>
      </div>
    </div>
  );
}
