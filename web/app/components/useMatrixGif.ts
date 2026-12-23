"use client";

// The Community composer's Gif tab (rooms, threads, DMs): the live chat's GIPHY search, offered by
// the same "may send" answer (chatGifs.tsx mayGif). A pick posts at once as its own event
// (matrixGif.ts: the GIPHY address as the body, the GIF in its field), in the box's thread when it
// has one; the draft is left alone.
//
// The room's seconds between one person's GIFs are kept here, in this page, because the homeserver
// cannot check them (staff exempt, as in the live chat). Accepted limit: a hand-written event can
// post a GIF where only subscribers may, or inside the wait; a moderator removes it.

import type { MatrixClient, Room } from "matrix-js-sdk";
import { useGifRoom, mayGif } from "@/app/lib/chatGifs";
import { useBadges } from "@/app/lib/BadgesContext";
import { matrixGifContent } from "@/app/lib/matrixGif";
import { threadRelation } from "@/app/lib/matrixThreads";
import type { FoundGif } from "@/app/lib/gifSearch";
import type { GifSource } from "./GifTab";

/** When this page last posted a GIF to the Community, ms. */
let lastGifAt = 0;

/** The Gif tab's source for this box, or null when this person may not send a GIF here. */
export function useMatrixGif({ client, room, thread, onSent }: {
  client: MatrixClient | null;
  room: Room | undefined;
  thread?: { rootId: string; latestId: () => string };
  onSent?: (eventId: string) => void;
}): GifSource | null {
  const gifRoom = useGifRoom();
  const { isAdmin, isMod, supporter, myMatrixId } = useBadges();
  if (!client || !room || !gifRoom.key || !mayGif(gifRoom, { signedIn: !!myMatrixId, supporter, isAdmin, isMod })) return null;

  /** Answers the picker's label when it did not go, else null. */
  async function onPick(g: FoundGif): Promise<string | null> {
    const content = matrixGifContent(g);
    if (!content) return "That GIF can't be sent";
    const staff = isAdmin || isMod;
    const waitMs = lastGifAt + gifRoom.gap * 1000 - Date.now();
    if (!staff && waitMs > 0) return `Wait ${Math.ceil(waitMs / 1000)}s`;
    if (thread) content["m.relates_to"] = threadRelation(thread.rootId, thread.latestId());
    const res = await client!.sendEvent(room!.roomId, "m.room.message" as never, content as never).catch(() => null);
    if (!res?.event_id) return "Not sent";
    if (!staff) lastGifAt = Date.now();
    onSent?.(res.event_id);
    return null;
  }

  return { provider: gifRoom.provider, key: gifRoom.key, rating: gifRoom.rating, onPick };
}
