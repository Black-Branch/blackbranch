// The one grouping a forum thread does to media (lead, 2026-11-11). Words and files are what the
// site's composers write: a comment with files is a captioned media event (the words are its caption)
// and any later files are bare media events in the thread; a post with a picture is an image root.
// When one Discord message carries several files, the mirror writes its later media events with a
// real (non-fallback) m.in_reply_to → the FIRST media event of that message, by the same sender.
// Those later files show grouped under the first one: not counted as comments, no reply/vote of their
// own. Nothing else is grouped — a site send's later files stay separate rows, as in a room.
// Pure; no SDK — the server reader and its tests share it.
//
// `.ts` relative imports: node --test loads this module (dockState.ts says why).

type Content = Record<string, unknown>;
export type AttachmentInput = { id: string; sender: string; type: string; content: Content };

const MEDIA_MSGTYPES = new Set(["m.image", "m.video", "m.audio", "m.file"]);

function isMediaMessage(type: string, content: Content): boolean {
  return type === "m.sticker" || (type === "m.room.message" && MEDIA_MSGTYPES.has(content.msgtype as string));
}

/** The message this one really answers: m.in_reply_to that is NOT the thread's fallback. */
export function answersTo(content: Content): string | null {
  const rel = content["m.relates_to"] as { rel_type?: string; is_falling_back?: unknown; "m.in_reply_to"?: { event_id?: unknown } } | undefined;
  if (!rel) return null;
  if (rel.rel_type === "m.thread" && rel.is_falling_back !== false) return null;
  const id = rel["m.in_reply_to"]?.event_id;
  return typeof id === "string" && id ? id : null;
}

/** Which media events are later files of another media event's send: a media event that really
 *  answers a MEDIA event by the SAME sender. Chains fold to the first event. */
export function attachmentsByMessage(events: readonly AttachmentInput[]): { of: Map<string, string[]>; ids: Set<string> } {
  const byId = new Map(events.map((e) => [e.id, e]));
  const ownerOf = (e: AttachmentInput, seen: Set<string>): string => {
    if (seen.has(e.id) || !isMediaMessage(e.type, e.content)) return e.id;
    seen.add(e.id);
    const target = answersTo(e.content);
    const t = target ? byId.get(target) : undefined;
    return t && t.sender === e.sender && isMediaMessage(t.type, t.content) ? ownerOf(t, seen) : e.id;
  };
  const of = new Map<string, string[]>();
  const ids = new Set<string>();
  for (const e of events) {
    const o = ownerOf(e, new Set());
    if (o === e.id) continue;
    ids.add(e.id);
    const list = of.get(o) ?? [];
    list.push(e.id);
    of.set(o, list);
  }
  return { of, ids };
}
