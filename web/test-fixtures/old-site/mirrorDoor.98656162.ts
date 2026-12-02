// FIXTURE — web/app/lib/forumMirror/mirrorDoor.ts exactly as it is at 98656162 (the door on prod before
// task 78), with only its two import paths changed for this folder. Read by oldSiteNewRelay.test.ts to
// prove an older site keeps reading a newer relay (the reviewer's B2). Never imported by the app.
// The forum mirror's way to the bridge's relay: the bridge's door (install/ooye/door.js,
// /v1/forum/*), with the door's own address rule, key, deadlines and size cap (discordDoor.ts
// askDoor). SERVER ONLY. Every answer is checked for its shape here: what the door says is never
// passed on as it came.
import { askDoor, type DoorConfig } from "../../app/lib/community/discordDoor.ts";
import type { ForumChannel, MirrorTransport, RelayAnswer, RelayConfig, RelayEvent, RelayStatus } from "../../app/lib/forumMirror/mirror.ts";

type Fetch = (input: string, init: RequestInit) => Promise<Response>;
const READ_MS = 10_000;
// A relay call may wait out one short Discord limit, then seat the person and send (each of its own
// calls has a 15 s deadline).
const SEND_MS = 60_000;
const SNOW = /^\d{17,20}$/;
const EVENT = /^\$[^\s]{1,255}$/;
const OUTCOMES = new Set(["refused", "limited", "unsure", "unreachable"]);
const WHYS = new Set(["notOurs", "noRecord", "tooMany", "ambiguous"]);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

function answerFrom(j: unknown): RelayAnswer {
  const a = j as Record<string, unknown> | null;
  if (a?.ok === true) {
    return {
      ok: true,
      ...(SNOW.test(String(a.threadId ?? "")) ? { threadId: a.threadId as string } : {}),
      ...(SNOW.test(String(a.messageId ?? "")) ? { messageId: a.messageId as string } : {}),
      ...(EVENT.test(String(a.eventId ?? "")) ? { eventId: a.eventId as string } : {}),
      ...(typeof a.as === "string" && /^@[^\s:]{1,255}:\S{1,255}$/.test(a.as) ? { as: a.as } : {}),
      ...(typeof a.gone === "boolean" ? { gone: a.gone } : {}),
      ...(SNOW.test(String(a.webhookId ?? "")) ? { webhookId: a.webhookId as string } : {}),
    };
  }
  const outcome = typeof a?.outcome === "string" && OUTCOMES.has(a.outcome) ? (a.outcome as "refused") : "unreachable";
  // The relay's cause, one of its three (what the admin card says rides on it).
  const why = typeof a?.why === "string" && WHYS.has(a.why) ? { why: a.why as "notOurs" } : {};
  return { ok: false, outcome, ...why };
}

const authorFrom = (v: unknown) => {
  const a = v as Record<string, unknown> | null;
  if (!a || !SNOW.test(String(a.id ?? ""))) return null;
  // The bridge account: null = the bridge has none for them; a missing or malformed one = unknown (undefined).
  const ghost = a.ghost === null ? null : typeof a.ghost === "string" && /^@[^\s:]{1,255}:\S{1,255}$/.test(a.ghost) ? a.ghost : undefined;
  return { id: a.id as string, username: str(a.username, 40), globalName: a.globalName ? str(a.globalName, 100) : null, nick: a.nick ? str(a.nick, 100) : null, bot: a.bot === true, ghost };
};
const tagsFrom = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && SNOW.test(x)).slice(0, 5) : []);

/** One event as the relay says it → the shape the mirror reads, or null. */
function eventFrom(v: unknown): RelayEvent | null {
  const e = v as Record<string, unknown> | null;
  if (!e || !Number.isInteger(e.seq) || !SNOW.test(String(e.threadId ?? ""))) return null;
  const base = { seq: e.seq as number, threadId: e.threadId as string };
  const msg = SNOW.test(String(e.messageId ?? "")) ? (e.messageId as string) : null;
  const n = Number.isInteger(e.attachments) ? Math.min(Math.max(e.attachments as number, 0), 20) : 0;
  switch (e.kind) {
    case "post": { const author = authorFrom(e.author); return author ? { ...base, kind: "post", title: str(e.title, 100), tags: tagsFrom(e.tags), author, content: str(e.content, 4000), attachments: n } : null; }
    case "comment": { const author = authorFrom(e.author); return author && msg ? { ...base, kind: "comment", messageId: msg, author, content: str(e.content, 4000), attachments: n } : null; }
    case "edit": return msg ? { ...base, kind: "edit", messageId: msg, content: str(e.content, 4000), attachments: n } : null;
    case "delete": return msg ? { ...base, kind: "delete", messageId: msg } : null;
    case "retitle": return { ...base, kind: "retitle", title: str(e.title, 100), tags: tagsFrom(e.tags) };
    case "thread-delete": return { ...base, kind: "thread-delete" };
    default: return null;
  }
}

export function doorTransport(config: () => DoorConfig | null | "bad", f?: Fetch): MirrorTransport {
  const cfg = () => { const c = config(); return c && c !== "bad" ? c : null; };
  const get = async (p: string) => { const c = cfg(); return c ? askDoor(c, p, { method: "GET" }, READ_MS, f) : null; };
  const post = async (p: string, body: unknown, ms: number) => { const c = cfg(); return c ? askDoor(c, p, { method: "POST", body }, ms, f) : null; };
  return {
    async status(): Promise<RelayStatus | null> {
      const a = await get("/v1/forum");
      const j = a?.status === 200 ? (a.json as Record<string, unknown> | null) : null;
      if (!j) return null;
      const c = j.config as Record<string, unknown> | null;
      const g = j.gateway as Record<string, unknown> | null;
      return {
        config: c ? { channelId: SNOW.test(String(c.channelId ?? "")) ? (c.channelId as string) : null, guildId: SNOW.test(String(c.guildId ?? "")) ? (c.guildId as string) : null,
          roomId: typeof c.roomId === "string" ? c.roomId.slice(0, 255) : null, hubId: typeof c.hubId === "string" ? c.hubId.slice(0, 255) : null, on: c.on === true } : null,
        gateway: { state: str(g?.state, 20) || "unknown", words: str(g?.words, 200) },
        head: Number.isInteger(j.head) ? (j.head as number) : 0,
        lastEventAt: typeof j.lastEventAt === "number" ? j.lastEventAt : null,
      };
    },
    async configure(c: RelayConfig) {
      const a = await post("/v1/forum/config", c, READ_MS);
      return a?.status === 200 && (a.json as { ok?: unknown } | null)?.ok === true;
    },
    async events(after: number) {
      const a = await get(`/v1/forum/events?after=${Math.max(0, Math.floor(after))}`);
      const j = a?.status === 200 ? (a.json as Record<string, unknown> | null) : null;
      if (!j || !Number.isInteger(j.head) || !Array.isArray(j.events)) return null;
      return { head: j.head as number, gap: j.gap === true, events: j.events.slice(0, 500).map(eventFrom).filter((e): e is RelayEvent => e !== null) };
    },
    async discord(op) {
      const a = await post("/v1/forum/discord", op, SEND_MS);
      return a?.status === 200 ? answerFrom(a.json) : { ok: false, outcome: "unreachable" };
    },
    async matrix(op) {
      const a = await post("/v1/forum/matrix", op, SEND_MS);
      return a?.status === 200 ? answerFrom(a.json) : { ok: false, outcome: "unreachable" };
    },
    async channels(guildId: string): Promise<ForumChannel[] | null> {
      if (!SNOW.test(guildId)) return null;
      const a = await get(`/v1/forum/channels?guild=${guildId}`);
      const list = a?.status === 200 ? (a.json as { channels?: unknown } | null)?.channels : null;
      if (!Array.isArray(list)) return null;
      return list.slice(0, 200).flatMap((c: Record<string, unknown>) => (SNOW.test(String(c?.id ?? "")) ? [{
        id: c.id as string, name: str(c.name, 100),
        tags: (Array.isArray(c.tags) ? c.tags : []).slice(0, 20).flatMap((t: Record<string, unknown>) => (SNOW.test(String(t?.id ?? "")) ? [{ id: t.id as string, name: str(t.name, 20) }] : [])),
      }] : []));
    },
  };
}
