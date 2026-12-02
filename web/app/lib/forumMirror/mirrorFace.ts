// A mirrored site author's picture, for Discord to fetch (a webhook message names its picture by an
// address, and the homeserver's media needs a token). Served ONLY by a random key the mirror made
// for someone whose post it sent (site.forum_mirror_faces): no key, no picture, so this is no way
// to look up an account. The picture is the person's own profile picture, already shown on
// Discord next to their post. SERVER ONLY.
import { imageContentType } from "../mediaHeaders.ts";
import { matrixBaseUrl } from "../matrixConfig.ts";
import { readBytesCapped, readJsonCapped, MATRIX_JSON_MAX_BYTES } from "../boundedBody.ts";
import { AVATAR_MAX_BYTES } from "../avatarThumb.ts";
import { randomBytes } from "node:crypto";
import type { Query } from "./mirror.ts";

const KEY = /^[A-Za-z0-9_-]{32}$/;
const TIMEOUT_MS = 8000;
const TTL_MS = 60 * 60 * 1000;
const MAX_CACHED = 500;
type Face = { body: ArrayBuffer; type: string };
const cache = new Map<string, Face & { until: number }>();
const inflight = new Map<string, Promise<Face | null>>();

/** Whose key this is, read at EVERY request (the picture bytes are cached, the answer to "may it be
 *  shown" never is): an erased key, or a deleted account's, answers nothing at once. */
const OWNER_SQL = `SELECT f.matrix_id FROM site.forum_mirror_faces f JOIN site.users u ON u.matrix_id = f.matrix_id
                    WHERE f.face_key = $1 AND u.deleted_at IS NULL`;

/** The person's key (made once), or null: no site account, or a deleted one. */
export async function faceKeyFor(query: Query, matrixId: string): Promise<string | null> {
  const r = await query(
    `INSERT INTO site.forum_mirror_faces (matrix_id, face_key)
       SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM site.users WHERE matrix_id = $1 AND deleted_at IS NULL)
     ON CONFLICT (matrix_id) DO UPDATE SET face_key = site.forum_mirror_faces.face_key RETURNING face_key`,
    [matrixId, randomBytes(24).toString("base64url")]);
  const k = r.rows[0]?.face_key;
  return typeof k === "string" ? k : null;
}

async function fetchFace(id: string, token: string, base: string, f: typeof fetch): Promise<Face | null> {
  const prof = await f(`${base}/_matrix/client/v3/profile/${encodeURIComponent(id)}/avatar_url`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" }).catch(() => null);
  if (!prof?.ok) return null;
  const mxc = String((((await readJsonCapped(prof, MATRIX_JSON_MAX_BYTES)) ?? {}) as { avatar_url?: unknown }).avatar_url ?? "");
  const [, , server, mediaId] = mxc.split("/");
  if (!mxc.startsWith("mxc://") || !server || !mediaId || !/^[A-Za-z0-9.-]+$/.test(server) || !/^[A-Za-z0-9_-]+$/.test(mediaId)) return null;
  const media = await f(`${base}/_matrix/client/v1/media/thumbnail/${server}/${mediaId}?width=128&height=128&method=crop`,
    { headers: { Authorization: `Bearer ${token}`, Accept: "image/*" }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" }).catch(() => null);
  if (!media?.ok) return null;
  const bytes = await readBytesCapped(media, AVATAR_MAX_BYTES);
  return bytes ? { body: bytes.buffer as ArrayBuffer, type: imageContentType(media.headers.get("content-type")) } : null;
}

/** The picture for a face key, or null (unknown key, no picture, no reader token). A miss is not kept. */
export async function mirrorFace(query: Query, key: string, o: { token?: string | null; base?: string; fetch?: typeof fetch; now?: () => number } = {}): Promise<Face | null> {
  if (!KEY.test(key)) return null;
  const token = o.token ?? process.env.MATRIX_READER_TOKEN ?? "";
  if (!token) return null;
  const owner = (await query(OWNER_SQL, [key])).rows[0]?.matrix_id;
  if (typeof owner !== "string") { cache.delete(key); return null; }
  const now = (o.now ?? Date.now)();
  const hit = cache.get(key);
  if (hit && hit.until > now) return { body: hit.body, type: hit.type };
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = fetchFace(owner, token, o.base ?? matrixBaseUrl(), o.fetch ?? fetch).catch(() => null).finally(() => inflight.delete(key));
  inflight.set(key, p);
  const face = await p;
  if (face) {
    cache.set(key, { ...face, until: now + TTL_MS });
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  }
  return face;
}
