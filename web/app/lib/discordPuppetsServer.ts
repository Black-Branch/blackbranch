// discordPuppets.ts with the real pool, the bridge's door and the site's ghost pattern. SERVER ONLY.
import pool from "@/lib/db";
import { discordGhostPattern } from "@/app/lib/discordSender";
import { doorSims } from "@/app/lib/community/discordDoor";
import { doorConfigNow } from "@/app/lib/community/desiredServer";
import { requestReconcile } from "@/app/lib/community/reconcileRequest";
import {
  createPuppetRefresher, PERSON_OF_PUPPET_SQL, puppetLooks, recordPuppets, refreshPuppets, SHOWN_PUPPETS_SQL,
  type PuppetDeps, type PuppetLook,
} from "@/app/lib/discordPuppets";

// On a bundle install the bridge runs beside the site and has no door; its host has no puppet read
// yet (the next slice), so there the site knows no puppets and every join is simply absent.
function deps(): PuppetDeps {
  return {
    query: (sql, params) => pool.query(sql, params),
    askSims: (ids) => doorSims(doorConfigNow(), ids),
    ghostPattern: discordGhostPattern(),
    reconcile: () => requestReconcile(),
  };
}

const TEN_MINUTES = 10 * 60_000;
const refresher = createPuppetRefresher(() => refreshPuppets(deps()), TEN_MINUTES);

/** Ask the bridge about linked people whose puppet is not known yet, at most once every ten minutes,
 *  never awaited by the caller's answer. */
export function refreshPuppetsSoon(): void {
  void refresher();
}

/** Right after a Discord link: that one person's puppet, if the bridge has met them. */
export async function recordPuppetFor(discordId: string): Promise<void> {
  await recordPuppets([discordId], deps()).catch(() => null);
}

/** What viewers may be told about these ids (consent-gated; discordPuppets.ts). */
export async function shownPuppetLooks(ids: string[]): Promise<Record<string, PuppetLook>> {
  const ghost = discordGhostPattern();
  if (!ghost || !ids.length) return {};
  const { rows } = await pool.query<{ puppet_mxid: string; person: string; person_name: string | null; person_avatar: string | null }>(SHOWN_PUPPETS_SQL, [ids, ghost]);
  return puppetLooks(ids, rows);
}

/** A moderator's target as the site acts on it: a linked bridge puppet IS its person (their ban,
 *  their ceiling: a mod who may not ban an admin may not ban the admin's puppet either), anything else
 *  is itself. "unavailable" when the link could not be read (the caller answers 503, never guesses). */
export async function moderationTarget(targetId: string | null): Promise<string | null | "unavailable"> {
  if (!targetId) return null;
  try {
    return (await personOfPuppet(targetId)) ?? targetId;
  } catch {
    return "unavailable";
  }
}

/** The live site account a bridge puppet is, for a moderator's action on it; null when none. */
async function personOfPuppet(matrixId: string): Promise<string | null> {
  const ghost = discordGhostPattern();
  if (!ghost || !new RegExp(ghost).test(matrixId)) return null;
  const { rows } = await pool.query<{ matrix_id: string }>(PERSON_OF_PUPPET_SQL, [matrixId, ghost]);
  return rows[0]?.matrix_id ?? null;
}
