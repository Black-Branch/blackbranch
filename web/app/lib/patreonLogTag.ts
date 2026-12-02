// How web's log lines name a Patreon member or user: `m:<8 hex>` / `u:<8 hex>`, never the id (the
// journal is kept as long as its size allows and no account erase reaches it). The same keyed
// derivation as stream-api's (config/patreon-ids.mjs, generated into both packages; the key from
// STREAM_API_SECRET), so one member's lines carry the same tag in both journals, before and after an
// erase. SERVER ONLY.
import crypto from "node:crypto";
import { PATREON_IDS } from "./patreonIds.generated.mjs";

let key: Buffer | null = null;
/** From the install's secret; never from an empty one (that would be a key anyone can compute, and the
 *  tag a plain hash a reader reverses by trying ids): without the secret, a random key of this
 *  process — tags then hold only within one run, which is all a log needs. */
function idKey(): Buffer {
  if (key) return key;
  const secret = process.env.STREAM_API_SECRET ?? "";
  if (!secret) console.warn("[patreon] STREAM_API_SECRET unset — log lines tag Patreon ids with a key of this process only");
  const k: Buffer = secret ? PATREON_IDS.key(crypto, secret) : crypto.randomBytes(32);
  key = k;
  return k;
}

/** @test-only a fresh key from the current environment (the tests unset and set the secret). */
export function _resetPatreonLogTagKeyForTests(): void {
  key = null;
}

/** A Patreon member, as a log line names it. */
export const memberTag = (memberId: string | null | undefined): string => PATREON_IDS.memberTag(crypto, idKey(), memberId);
/** A Patreon user, as a log line names it. */
export const userTag = (userId: string | null | undefined): string => PATREON_IDS.userTag(crypto, idKey(), userId);
