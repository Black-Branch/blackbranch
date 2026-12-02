// Identity pre-link on a provider sign-in (ROADMAP 29, after ADR 0154). Someone who signs in to
// the site through Twitch or Discord has proved who they are there; the site links that platform
// identity to their account at once — chat history, badges and bans follow them as one person —
// through the ONE claim path (platformAccountLink.ts, identity mode: no posting token). Posting is
// a second consent: the Linked accounts connect flow ("Allow sending to …").
//
// THE PROOF is MAS's own upstream link for the account, read from MAS's admin API: MAS makes a
// link only after that provider's sign-in, and its subject is the provider's id for the person.
// Nothing the browser sends takes part — the account is the one whoami named at sign-in, and a
// name, an address or a display name is never matched. A link counts only when it is the
// account's own (its user id), names a pre-link slot's FIXED provider id (signinProviderId), MAS
// has that provider at the slot's issuer, and the subject has the shape of that platform's ids.
// Google and the generic OpenID slot prove no platform identity: nothing to link.
//
// Best-effort by contract, like the identity resolve: an admin API that refuses (no
// `urn:mas:admin` grant), is unreachable or answers garbage links nothing and logs one line; the
// sign-in is never failed or delayed (the callback runs this after its answer). Every sign-in
// re-reads it: a link made is a no-op the next time, a refusal is re-judged.

import { signinProviderId } from "./instanceSchema.generated.mjs";
import { masUserByName, masUpstreamLinks, masUpstreamIssuer, type MasAdmin } from "./matrixMasAdmin.ts";
import type { LinkClaim, LinkResult } from "./platformAccountLink.ts";

/** The slots whose sign-in proves a platform identity, with the issuer that slot renders
 *  (install/matrix/render.sh mx_render_signin). The site's platform key equals the slot's.
 *  @test-only exported so signinPrelink.test.ts pins the list (Google and OpenID are not in it);
 *  readUpstreamProofs (this file) is its reader. */
export const PRELINK_SLOTS = [
  { platform: "twitch", issuer: "https://id.twitch.tv/oauth2" },
  { platform: "discord", issuer: "https://discord.com" },
] as const;

/** Twitch user ids and Discord snowflakes are decimal numbers. */
const PLATFORM_ID = /^[0-9]{1,20}$/;

export type UpstreamProof = { platform: string; platformUserId: string; accountName: string };

const sameIssuer = (a: string | null, b: string) => !!a && a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/**
 * The platform identities MAS has verified for the account `username` on this server.
 * `ok: false` = the question could not be asked (nothing may be concluded from it).
 * @test-only exported so signinPrelink.test.ts drives the proof rules on their own;
 * prelinkOnSignIn (this file) is its caller.
 */
export async function readUpstreamProofs(admin: MasAdmin, username: string): Promise<{ ok: true; proofs: UpstreamProof[] } | { ok: false; code: string }> {
  const t = await admin.token(AbortSignal.timeout(8_000));
  if (!t.ok) return t;
  const found = await masUserByName(admin, t.token, username);
  if (!found.ok) return found;
  if (!found.user || found.user.deactivated) return { ok: true, proofs: [] };
  const links = await masUpstreamLinks(admin, t.token, found.user.id);
  if (!links.ok) return links;
  const proofs: UpstreamProof[] = [];
  for (const slot of PRELINK_SLOTS) {
    const providerId = signinProviderId(slot.platform, null);
    if (!providerId) continue;
    const mine = links.links.filter((l) => l.providerId === providerId && l.userId === found.user!.id && PLATFORM_ID.test(l.subject));
    if (!mine.length) continue;
    const issuer = await masUpstreamIssuer(admin, t.token, providerId);
    if (!issuer.ok || !sameIssuer(issuer.issuer, slot.issuer)) continue;
    // One account per platform: MAS can hold two links of one provider for an account (linked from
    // two upstream accounts); then neither is the proof of "the" account, so neither is used.
    if (mine.length !== 1) continue;
    const l = mine[0]!;
    proofs.push({ platform: slot.platform, platformUserId: l.subject, accountName: (l.accountName ?? "").slice(0, 100) });
  }
  return { ok: true, proofs };
}

export type PrelinkOutcome = "linked" | "already" | "held_elsewhere" | "other_account_here" | "unlinked";

export type PrelinkDeps = {
  admin: MasAdmin;
  /** This install's server name: only an account on it has a link at OUR MAS. */
  serverName: string;
  claim: (c: LinkClaim) => Promise<LinkResult>;
  query: (sql: string, params: unknown[]) => Promise<unknown>;
  /** stream-api /identity/merge for the person (folds their canonicals into one). */
  merge: (matrixId: string) => Promise<void>;
  log: Pick<Console, "warn">;
};

const MARK_SQL = `INSERT INTO site.prelink_marks (matrix_id, platform, platform_id, kind) VALUES ($1, $2, $3, $4)
  ON CONFLICT (matrix_id, platform, platform_id) DO UPDATE SET kind = EXCLUDED.kind, marked_at = now()
  WHERE site.prelink_marks.kind <> 'unlinked'`;

/** Link every platform identity MAS proves for `matrixId`. Never throws; returns what happened per
 *  platform (null = nothing could be asked). */
export async function prelinkOnSignIn(matrixId: string, deps: PrelinkDeps): Promise<Record<string, PrelinkOutcome> | null> {
  try {
    const suffix = `:${deps.serverName}`;
    if (!deps.serverName || !matrixId.startsWith("@") || !matrixId.endsWith(suffix)) return null;
    const username = matrixId.slice(1, -suffix.length);
    const read = await readUpstreamProofs(deps.admin, username);
    if (!read.ok) {
      deps.log.warn(`[prelink] not asked: ${read.code}`);
      return null;
    }
    // Every sign-in re-judges: the last sign-in's refusals go, and come back if they still hold.
    await deps.query(`DELETE FROM site.prelink_marks WHERE matrix_id = $1 AND kind <> 'unlinked' AND platform = ANY($2::text[])`,
      [matrixId, PRELINK_SLOTS.map((s) => s.platform)]);
    const out: Record<string, PrelinkOutcome> = {};
    for (const p of read.proofs) {
      const r = await deps.claim({
        matrixId, platform: p.platform, platformUserId: p.platformUserId, displayName: p.accountName,
        accessToken: null, refreshToken: null, expiresAt: 0, scope: "", identityOnly: true,
      });
      if (r.linked) {
        out[p.platform] = r.created ? "linked" : "already";
        if (r.created && r.canonicalId) await deps.merge(matrixId).catch(() => {});
        continue;
      }
      const kind: PrelinkOutcome = r.reason ?? "held_elsewhere";
      out[p.platform] = kind;
      if (kind !== "unlinked") await deps.query(MARK_SQL, [matrixId, p.platform, p.platformUserId, kind]);
    }
    // Outcomes only, no ids; a sign-in that changed nothing says nothing.
    const words = Object.entries(out).filter(([, v]) => v !== "already").map(([k, v]) => `${k}=${v}`).join(" ");
    if (words) deps.log.warn(`[prelink] ${words}`);
    return out;
  } catch (e) {
    deps.log.warn(`[prelink] failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
