// A support ticket's number (task 87, item 2: "tickets should probably be numbered in my view so i
// actually know what ticket is which"). The number IS site.support_tickets.id — no column of its
// own — written `#261` everywhere: the Admin Panel's list and its notes, and the line a viewer reads
// when they file one, so they can quote it.

/** `#261`. */
export function ticketNo(id: number): string {
  return `#${id}`;
}

/** A typed ticket number ("261", "#261", " # 261 "), or null when the text is not one. */
export function parseTicketNo(s: string): number | null {
  const m = /^#?\s*(\d{1,9})$/.exec(s.trim());
  const n = m ? Number(m[1]) : 0;
  return n > 0 ? n : null;
}

const FILED = "Filed. A human reads these — expect a follow-up if it needs one.";

/** The help desk's line once a ticket is filed. */
export function filedLine(id: number | null | undefined): string {
  return id ? `Filed as ticket ${ticketNo(id)}. A human reads these — expect a follow-up if it needs one. Quote ${ticketNo(id)} if you ask about it.` : FILED;
}

/** The chat notice after `/bug`. */
export function bugFiledNotice(id: number | null | undefined): string {
  return id ? `✓ Bug filed as ticket ${ticketNo(id)} — thank you. Quote ${ticketNo(id)} if you ask about it.` : "✓ Bug filed — thank you. The mods will see it.";
}

/** The Admin Panel list's search: a number finds that ticket only (the whole number); words find
 *  the text, the kind or who sent it. An empty search matches every ticket. */
export function ticketMatches(t: { id: number; kind: string; body: string; who: string }, q: string): boolean {
  const s = q.trim();
  if (!s) return true;
  const no = parseTicketNo(s);
  if (no !== null) return t.id === no;
  const low = s.toLowerCase();
  return [t.body, t.kind, t.who].some((x) => x.toLowerCase().includes(low));
}

/** A ticket as the panel keeps it: its id a number. `site.support_tickets.id` is a bigint, which the
 *  database driver hands over as TEXT ("261"), so the routes send text; compared with `===` to a typed
 *  number it never matched (the reviewer, task 87). One place turns it into the number. */
export function numericId<T extends { id: unknown }>(t: T): T & { id: number } {
  return { ...t, id: Number(t.id) };
}
