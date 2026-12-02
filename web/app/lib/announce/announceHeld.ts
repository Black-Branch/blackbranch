// The settings a post is decided on, each read WITH who last saved it in the same row — so the value
// checked and the value used can never be two reads apart — plus the titles the site sent (Post as:
// Me). Precedence as everywhere: a server variable > the row > the schema's default. The query is
// injected (announceSnapshot.ts passes the pool; the database test its own transaction).

import { INSTANCE_KEYS, resolveInstanceValue } from "../instanceSchema.generated.mjs";
import type { OwnerKey } from "./announceAuth.ts";
import type { StreamerSetting, TitleSet } from "./announceWords.ts";

export type HeldQuery = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export const OWNER_KEYS: readonly OwnerKey[] = ["announce.template", "announce.ping", "announce.roomId"];
const STREAMER = "streamer.displayName";
/** The newest titles kept per platform (the writer prunes to this). */
export const TITLE_SETS_KEPT = 50;

export type Held = {
  template: string | null;
  roomSetting: string | null;
  pingSetting: boolean;
  streamer: StreamerSetting;
  /** Who last saved each setting a post depends on (absent = never saved: its default). */
  authors: Partial<Record<OwnerKey, string>>;
  /** Those set by a server variable. */
  envKeys: OwnerKey[];
  /** Newest first; null = could not be read (or not asked). */
  titleSets: TitleSet[] | null;
};

export async function readHeld(query: HeldQuery, env: Record<string, string | undefined>, o: { titles: boolean }): Promise<Held> {
  const keys = [...OWNER_KEYS, STREAMER];
  const { rows } = await query(`SELECT key, value, updated_by FROM site.instance_config WHERE key = ANY($1::text[])`, [keys]);
  const row = new Map(rows.map((r) => [String(r.key), r]));
  const resolve = (key: string) => {
    const e = INSTANCE_KEYS.find((x) => x.key === key)!;
    const r = row.get(key);
    return { ...resolveInstanceValue(e, env, r ? { [key]: r.value } : {}), by: r && typeof r.updated_by === "string" ? r.updated_by : null };
  };
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const t = resolve("announce.template"), p = resolve("announce.ping"), room = resolve("announce.roomId"), s = resolve(STREAMER);
  const all = { "announce.template": t, "announce.ping": p, "announce.roomId": room } as const;
  const authors: Partial<Record<OwnerKey, string>> = {};
  for (const k of OWNER_KEYS) if (all[k].by !== null) authors[k] = all[k].by!;
  let titleSets: TitleSet[] | null = null;
  if (o.titles) {
    titleSets = await query(
      `SELECT platform, title, matrix_id FROM site.stream_title_sets ORDER BY set_at DESC, id DESC LIMIT $1`, [TITLE_SETS_KEPT * 4],
    ).then((r) => r.rows.map((x) => ({ platform: String(x.platform), title: String(x.title), by: String(x.matrix_id) })), () => null);
  }
  return {
    template: str(t.value), roomSetting: str(room.value), pingSetting: p.value === true,
    streamer: { value: str(s.value), by: s.source === "database" ? s.by : null, env: s.source === "env" },
    authors, envKeys: OWNER_KEYS.filter((k) => all[k].source === "env"), titleSets,
  };
}
