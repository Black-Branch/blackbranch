// The forum room as the forum mirror reads it: the site's forum reader account (MATRIX_READER_TOKEN,
// an ordinary member with no powers, the same one the Forums tab reads with) at the site's own
// homeserver address. Read only. SERVER ONLY.
import { matrixBaseUrl } from "../matrixConfig.ts";
import type { RoomEvent, RoomReader } from "./mirror.ts";

const TIMEOUT_MS = 8000;
const PAGE = 100;
const CAP = 4_194_304;
const FILTER = encodeURIComponent(JSON.stringify({ types: ["m.room.message", "m.room.redaction", "m.reaction"], lazy_load_members: true }));

export function roomReader(o: { token: string | null; base?: () => string; fetch?: typeof fetch }): RoomReader {
  const f = o.fetch ?? fetch;
  const enc = encodeURIComponent;
  async function get(path: string): Promise<Record<string, unknown> | null> {
    if (!o.token) return null;
    try {
      const res = await f(`${(o.base ?? matrixBaseUrl)()}${path}`, { headers: { Authorization: `Bearer ${o.token}` }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store", redirect: "error" });
      if (!res.ok) { await res.body?.cancel().catch(() => {}); return null; }
      if (Number(res.headers.get("content-length") ?? 0) > CAP) { await res.body?.cancel().catch(() => {}); return null; }
      const text = await res.text();
      return text.length > CAP ? null : (JSON.parse(text) as Record<string, unknown>);
    } catch { return null; }
  }
  return {
    async head(roomId) {
      const j = await get(`/_matrix/client/v3/rooms/${enc(roomId)}/messages?dir=b&limit=1&filter=${FILTER}`);
      return typeof j?.start === "string" ? j.start : null;
    },
    async since(roomId, from) {
      const j = await get(`/_matrix/client/v3/rooms/${enc(roomId)}/messages?dir=f&limit=${PAGE}&from=${enc(from)}&filter=${FILTER}`);
      if (!j) return null;
      const chunk = Array.isArray(j.chunk) ? (j.chunk as RoomEvent[]) : [];
      return { next: typeof j.end === "string" ? j.end : from, events: chunk.filter((e) => e && typeof e.event_id === "string" && typeof e.sender === "string") };
    },
    async redacted(roomId, eventId) {
      // The homeserver says an event was removed by carrying the removal that it APPLIED
      // (redacted_because); a removal it refused (no power) leaves the event as it was.
      const j = await get(`/_matrix/client/v3/rooms/${enc(roomId)}/event/${enc(eventId)}`);
      if (!j || typeof j.event_id !== "string") return null;
      const u = j.unsigned as Record<string, unknown> | undefined;
      return !!u && typeof u.redacted_because === "object" && u.redacted_because !== null;
    },
    async member(roomId, userId) {
      const j = await get(`/_matrix/client/v3/rooms/${enc(roomId)}/state/m.room.member/${enc(userId)}`);
      if (!j) return null;
      return { name: typeof j.displayname === "string" ? j.displayname : null, avatar: typeof j.avatar_url === "string" && j.avatar_url.startsWith("mxc://") ? j.avatar_url : null };
    },
  };
}
