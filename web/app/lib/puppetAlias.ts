// The asked ids plus the people the shown puppets are (discordPuppets.ts puppetLooks), so a lookup by
// Matrix id reads the person's own row for their puppet. Pure.
import type { PuppetLook } from "./discordPuppets.ts";

export function withPersons(ids: string[], puppets: Record<string, PuppetLook>): string[] {
  const out = new Set(ids);
  for (const id of ids) { const a = puppets[id]?.a; if (a) out.add(a); }
  return [...out];
}

/** The badges a person's DISCORD line wears: theirs, minus the staff ones (the mod badge, and any badge
 *  marked a mod's) — a stolen Discord account must not speak on the site with a moderator's mark
 *  (task 70, the lead's call on F5). Name, colour and ordinary badges stay. */
export function withoutStaffBadges<B extends { id: number; isMod?: boolean }>(badges: B[], modBadgeId: number | null): B[] {
  return badges.filter((b) => b.isMod !== true && b.id !== modBadgeId);
}

/** One member-list row per person (ADR 0158): a shown puppet whose person is also in the list is
 *  left out, and the person's row says they are on Discord too. Ids in the list's own order. */
export function oneRowPerPerson(ids: string[], looks: Record<string, PuppetLook>): { ids: string[]; alsoDiscord: Set<string> } {
  const here = new Set(ids);
  const alsoDiscord = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const a = looks[id]?.a;
    if (a && a !== id && here.has(a)) { alsoDiscord.add(a); continue; }
    out.push(id);
  }
  return { ids: out, alsoDiscord };
}

/** A per-id answer with each shown puppet answering as its person (`byId` keyed by the people). */
export function aliased<T>(ids: string[], puppets: Record<string, PuppetLook>, byId: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const id of ids) {
    const v = byId[puppets[id]?.a ?? id];
    if (v !== undefined) out[id] = v;
  }
  return out;
}
