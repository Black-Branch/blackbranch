// The forum mirror, wired to this process: Postgres, the bridge's door (the relay behind it), the
// forum reader account, the site's word filter and the bridge's account pattern. SERVER ONLY.
// mirror.ts holds the rules; mirrorAdmin.ts the page. While the mirror is off (the default) a
// tick reads one row and does nothing else; with no door set up it does not even ask.
import pool from "@/lib/db";
import { classify } from "../blacklist.ts";
import { isCrosspostLocked } from "../lockdown.ts";
import { isDiscordGhost } from "../discordSender.ts";
import { installValue } from "../installValues.ts";
import { doorConfigNow, readBridgeLinks } from "../community/desiredServer.ts";
import { instanceString } from "../instanceConfigServer.ts";
import { createForumMirror, type Query } from "./mirror.ts";
import { doorTransport } from "./mirrorDoor.ts";
import { roomReader } from "./mirrorRoom.ts";
import { faceKeyFor } from "./mirrorFace.ts";
import { appendModLog } from "../modlog.ts";
import { streamApiFetch } from "../streamApi.ts";
import type { MirrorAdminDeps } from "./mirrorAdmin.ts";

const TICK_MS = 10_000;
const query: Query = (sql, params) => pool.query(sql, params as unknown[]) as unknown as ReturnType<Query>;
const transport = doorTransport(doorConfigNow);
const doorSet = () => { const c = doorConfigNow(); return c !== null && c !== "bad"; };

async function hubRoomId(): Promise<string | null> {
  const { rows } = await pool.query<{ matrix_room_id: string | null }>(
    `SELECT matrix_room_id FROM site.community_spaces WHERE kind = 'hub' AND matrix_room_id IS NOT NULL ORDER BY id LIMIT 1`);
  return rows[0]?.matrix_room_id ?? instanceString("matrix.rooms.hub");
}

/** The address Discord fetches a mirrored site author's picture from: a random key per person
 *  (site.forum_mirror_faces), served by /api/forum/face/<key>. No picture, or no site account: null. */
async function face(matrixId: string): Promise<string | null> {
  const origin = installValue("site.origin");
  if (!origin.startsWith("https://")) return null;
  const k = await faceKeyFor(query, matrixId);
  return k ? `${origin}/api/forum/face/${k}` : null;
}

const HOLDER = Symbol.for("blackbranch.forumMirror");
type Holder = { [HOLDER]?: { mirror: ReturnType<typeof createForumMirror>; timer: ReturnType<typeof setInterval> | null } };

function holder() {
  const g = globalThis as Holder;
  g[HOLDER] ??= {
    timer: null,
    mirror: createForumMirror({
      query, transport, hubRoomId, face,
      // The operator's alert: keys and counts only (stream-api notify.js; one push per key per 15 minutes).
      notify: (key, title, message) => {
        void streamApiFetch("/ops/notify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, title, message }) }).catch(() => {});
      },
      room: roomReader({ token: process.env.MATRIX_READER_TOKEN ?? null }),
      isGhost: isDiscordGhost,
      verdict: (text) => classify(text).action,
      locked: isCrosspostLocked,
      tx: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const r = await fn((sql, params) => c.query(sql, params as unknown[]) as unknown as ReturnType<Query>);
          await c.query("COMMIT");
          return r;
        } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
      },
    }),
  };
  return g[HOLDER];
}

/** Is the forum mirror switched on? Its own switch (the row a pass reads, mirror.ts CONFIG_SQL), and
 *  false with no door set up (a pass then does not even ask). null: the row could not be read. */
export async function forumMirrorSwitchedOn(): Promise<boolean | null> {
  if (!doorSet()) return false;
  const row = await query(`SELECT enabled FROM site.forum_mirror WHERE id = 1`).then((r) => r.rows[0] as { enabled?: unknown } | undefined, () => null);
  return row === null ? null : row?.enabled === true;
}

/** The page's deps (mirrorAdmin.ts): the relay only when the door is set up. */
export function mirrorAdminDeps(): MirrorAdminDeps {
  return { query, transport: doorSet() ? transport : null, links: readBridgeLinks, hubRoomId, repair: (by) => holder().mirror.repair(by), modLog: appendModLog };
}

/** instrumentation.ts: one tick every 10 s for the life of the process. */
export function startForumMirror() {
  const h = holder();
  if (h.timer) return;
  const run = () => {
    if (!doorSet()) return;
    h.mirror.tick().catch((e: unknown) => console.warn(`[forum-mirror] a pass stopped: ${e instanceof Error ? e.name : "error"}`));
  };
  h.timer = setInterval(run, TICK_MS);
  h.timer.unref?.();
}
