// The quote above a reply ("↩ name: text"), from the server's own copy of the replied-to line —
// never from the browser, which could name anyone as having said anything. A site line is its
// site.chat_messages row (a card's name is the one the card shows); a platform line is its
// stream.chat_log row on that platform. Only a VISIBLE line is quoted: a deleted one, or an
// account deletion's kept evidence, quotes nothing. A failed read quotes nothing.
// Relative imports, so node --test can run it.

import { messageVisibleSql } from "./instanceSchema.generated.mjs";
import { isNativePlatform } from "./nativePlatform.ts";

export type ReplyQuery = (sql: string, params: unknown[]) => Promise<{ rows: { reply_username: string | null; message: string | null }[] }>;
export type ReplyQuote = { username: string | null; text: string | null };

const NONE: ReplyQuote = { username: null, text: null };
/** The lengths the composer's quote has always been cut to. */
const NAME_MAX = 50;
const TEXT_MAX = 100;

const SITE_LINE = `
  SELECT CASE WHEN m.event_kind IS NOT NULL THEN m.event_json->>'username'
              ELSE COALESCE(u.display_name, m.matrix_id) END AS reply_username,
         m.message
    FROM site.chat_messages m
    LEFT JOIN site.users u ON u.matrix_id = m.matrix_id
   WHERE m.id = $1 AND ${messageVisibleSql("m")}`;

const PLATFORM_LINE = `
  SELECT cl.username AS reply_username, cl.message
    FROM stream.chat_log cl
   WHERE cl.id = $1 AND cl.platform = $2 AND ${messageVisibleSql("cl")}`;

export async function replyQuote(q: ReplyQuery, replyToId: unknown, replyToPlatform: string | null): Promise<ReplyQuote> {
  const id = Number(replyToId);
  if (!Number.isSafeInteger(id) || id <= 0) return NONE;
  const native = replyToPlatform == null || isNativePlatform(replyToPlatform);
  const { rows } = await (native ? q(SITE_LINE, [id]) : q(PLATFORM_LINE, [id, replyToPlatform]))
    .catch(() => ({ rows: [] as { reply_username: string | null; message: string | null }[] }));
  const r = rows[0];
  if (!r) return NONE;
  return {
    username: typeof r.reply_username === "string" ? r.reply_username.slice(0, NAME_MAX) : null,
    text: typeof r.message === "string" ? r.message.slice(0, TEXT_MAX) : null,
  };
}
