// What a go-live post under an admin's own account (Post as: Me) may say. Pure.
//
// The words of such a post are that admin's, or neutral by construction — never another admin's.
// Per placeholder:
//   {streamer}    the setting streamer.displayName, read with who last saved it in the same row.
//                 It goes in when it is unset (then the site's name, as always), set by a server
//                 variable, last saved by the server itself (setup, a seed, a deploy: an author that
//                 is not a person's Matrix id), or last saved by the enrolled admin. Last saved by
//                 any other person: the post says the site's name in its place.
//   {title}       the platforms' title. It goes in only when the site itself sent those words to
//                 that platform for the enrolled admin: the newest site.stream_title_sets row with
//                 those words for that platform is theirs (the row is written BEFORE the send, so a
//                 title the site sent is always someone's). A title set on the platform itself is
//                 nobody's words here — the site cannot tell who typed it, and which channel it
//                 reads is a setting other admins can change — so it is left out; so is any title
//                 when the rows could not be read. The first platform (in the go-live order) whose
//                 title is theirs is used.
//   {site} {link} the install's name and address: install-tier, set by whoever installed the
//                 server, never from the Admin Panel. Neutral.
//   {platforms}   which platforms are live: a fact, not anyone's words. Neutral.
// Nothing here blocks a post: a value left out is left out (the template's empty-line rule), and
// the cards say which and why (`leftOutLine`).
//
// A separate account (`enrolled` null) posts the site's own words, as before.

import { MAX_TITLE, type GoLiveFacts } from "./announceText.ts";

/** A title the site sent to a platform, and the admin it was sent for. */
export type TitleSet = { platform: string; title: string; by: string };
/** The streamer's name setting with who last saved it (null = never saved), or a server variable. */
export type StreamerSetting = { value: string | null; by: string | null; env: boolean };
/** A placeholder left out of a post under the enrolled admin's account, and why. */
export type LeftOut =
  | { placeholder: "streamer"; by: string }
  /** `by` null = not sent from the site; `unread` = the records could not be read. */
  | { placeholder: "title"; platform: string; by: string | null; unread: boolean };

/** Words compared the way the post writes them.
 *  @test-only wordsFor is its consumer; the test pins the comparison on its own. */
export const sameTitle = (t: string): string => t.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
/** A person's write (a Matrix id), not the server's own (setup, a seed, a deploy, a migration).
 *  @test-only wordsFor is its consumer; the test pins which authors are people on its own. */
export const byPerson = (by: string | null): by is string => !!by && by.startsWith("@");

/** The title candidates in the go-live order (`facts.titles`; a bare `title` has no platform). */
function candidates(facts: GoLiveFacts): readonly { platform: string; title: string }[] {
  if (facts.titles) return facts.titles.filter((c) => sameTitle(c.title));
  return facts.title && sameTitle(facts.title) ? [{ platform: "", title: facts.title }] : [];
}

/**
 * The facts a post under `enrolled`'s account is made from, and what was left out. `titleSets`:
 * newest first; null = could not be read. `enrolled` null: the site's own account, every value as
 * the site knows it.
 */
export function wordsFor(o: { enrolled: string | null; streamer: StreamerSetting; titleSets: readonly TitleSet[] | null; facts: GoLiveFacts }): { facts: GoLiveFacts; leftOut: LeftOut[] } {
  const site = o.facts.site;
  const name = (o.streamer.value ?? "").trim();
  if (o.enrolled === null) return { facts: { ...o.facts, streamer: name || site }, leftOut: [] };
  const leftOut: LeftOut[] = [];
  let streamer = name || site;
  if (name && !o.streamer.env && byPerson(o.streamer.by) && o.streamer.by !== o.enrolled) {
    streamer = site;
    leftOut.push({ placeholder: "streamer", by: o.streamer.by });
  }
  const sets = o.titleSets;
  const setter = (c: { platform: string; title: string }): string | null =>
    sets?.find((s) => s.platform === c.platform && sameTitle(s.title) === sameTitle(c.title))?.by ?? null;
  const list = candidates(o.facts);
  const theirs = sets ? list.find((c) => setter(c) === o.enrolled) : undefined;
  if (!theirs && list.length) {
    const first = list[0]!;
    leftOut.push({ placeholder: "title", platform: first.platform, by: setter(first), unread: sets === null });
  }
  return { facts: { ...o.facts, streamer, title: theirs ? theirs.title : null }, leftOut };
}

const PLATFORM: Record<string, string> = { twitch: "Twitch", youtube: "YouTube", kick: "Kick", streamplace: "Streamplace" };

/**
 * The cards' plain line for one placeholder left out. `names`: display names by Matrix id;
 * `yours`: "your account" for the enrolled admin, else "<name>'s account".
 */
export function leftOutLine(l: LeftOut, o: { names: Readonly<Record<string, string | null>>; yours: string; site: string }): string {
  const who = (id: string) => o.names[id] || id;
  if (l.placeholder === "streamer") {
    return `The streamer's name was last saved by ${who(l.by)}, so posts under ${o.yours} say "${o.site}" in its place. Save it again from that account (Site › General › Streamer) to use it.`;
  }
  const on = PLATFORM[l.platform] ? ` on ${PLATFORM[l.platform]}` : "";
  if (l.unread) return `Who set the stream title could not be read, so it is left out of posts under ${o.yours}.`;
  if (l.by) return `The stream title${on} was last set by ${who(l.by)} in Stream info, so it is left out of posts under ${o.yours}. Send a title from Stream info on that account to include one.`;
  return `The stream title${on} was not sent from Stream info, so it is left out of posts under ${o.yours}. Send it from Stream info on that account to include it.`;
}
