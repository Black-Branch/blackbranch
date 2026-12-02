import { SearchOrderBy, type ISearchRequestBody, type ISearchResponse, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk";
import { isEncryptedRoom } from "./matrixRooms";
import { stripReplyFallback } from "./stripReplyFallback";

// Search of one room, the simple version (ROADMAP 24a slice 2). An unencrypted room asks the
// homeserver (`/search`, filtered to this room, newest first). The server cannot read an encrypted
// room, so there the client searches what it has decrypted — the messages loaded on this device —
// and the panel says so.

export type SearchHit = { eventId: string; sender: string; ts: number; body: string };
export type SearchScope = "server" | "loaded";

/** Where a room's search runs. */
export function searchScope(room: Room): SearchScope {
  return isEncryptedRoom(room) ? "loaded" : "server";
}

/** What the panel says under the box, so a person knows what was searched. */
export const SCOPE_WORDS: Record<SearchScope, string> = {
  server: "Searches every message in this room.",
  loaded: "Searches the messages loaded on this device. This room is encrypted, so the server can't search it.",
};

/** The homeserver request for `term` in one room: newest first, no context or state.
 *  @test-only exported so the request shape is pinned directly; searchRoom is its caller. */
export function searchRequest(roomId: string, term: string): ISearchRequestBody {
  return {
    search_categories: {
      room_events: {
        search_term: term,
        keys: ["content.body"],
        filter: { rooms: [roomId] },
        order_by: SearchOrderBy.Recent,
        event_context: { before_limit: 0, after_limit: 0, include_profile: false },
      },
    },
  };
}

/** The hits in a `/search` answer for one room; anything malformed or from another room is dropped.
 *  @test-only exported so the answer parsing is pinned directly; searchRoom is its caller. */
export function searchHits(res: ISearchResponse, roomId: string): { hits: SearchHit[]; next?: string } {
  const events = res?.search_categories?.room_events;
  const hits: SearchHit[] = [];
  for (const r of events?.results ?? []) {
    const ev = r?.result;
    const body = (ev?.content as { body?: unknown } | undefined)?.body;
    if (!ev?.event_id || ev.room_id !== roomId || typeof body !== "string") continue;
    hits.push({ eventId: ev.event_id, sender: ev.sender, ts: ev.origin_server_ts, body: stripReplyFallback(body) });
  }
  return { hits, next: events?.next_batch };
}

const LOADED_LIMIT = 50;

/** The decrypted messages this device holds for the room that contain `term` (any case), newest first.
 *  @test-only exported so the encrypted-room search is pinned directly; searchRoom is its caller. */
export function searchLoaded(room: Room, term: string): SearchHit[] {
  const needle = term.trim().toLocaleLowerCase();
  if (!needle) return [];
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  const events: MatrixEvent[] = room.getUnfilteredTimelineSet().getTimelines().flatMap((t) => t.getEvents());
  for (const ev of events) {
    const id = ev.getId();
    if (!id || seen.has(id) || ev.isRedacted() || ev.isDecryptionFailure()) continue;
    if (ev.getType() !== "m.room.message") continue; // still encrypted, or not a message
    if (ev.isRelation("m.replace")) continue; // an edit's own event; the original is listed
    const raw = (ev.getContent() as { body?: unknown }).body;
    if (typeof raw !== "string") continue;
    const body = stripReplyFallback(raw);
    if (!body.toLocaleLowerCase().includes(needle)) continue;
    seen.add(id);
    hits.push({ eventId: id, sender: ev.getSender() ?? "", ts: ev.getTs(), body });
  }
  return hits.sort((a, b) => b.ts - a.ts).slice(0, LOADED_LIMIT);
}

/** One search of the room: the server's answer for an unencrypted room, the loaded messages for an encrypted one. */
export async function searchRoom(client: MatrixClient, room: Room, term: string): Promise<SearchHit[]> {
  const q = term.trim();
  if (!q) return [];
  if (searchScope(room) === "loaded") return searchLoaded(room, q);
  const res = await client.search({ body: searchRequest(room.roomId, q) });
  return searchHits(res, room.roomId).hits;
}
