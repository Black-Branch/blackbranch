// The bridge's media janitor in one verdict (task 78 round 6, the second seat's T2): the ONE reading
// of the relay's report, shared by the Forum card (mirrorAdmin.ts) and the Doctor (doctorFacts.ts
// forumJanitor, row discord.janitor), so the two never disagree.
//
// The janitor (install/ooye/janitor.js) is the one holder of the homeserver admin token. Every process
// in the bridge's container can reach it, so a break-in to the bridge could skip the relay's checks:
// its cap ("limited") is then the bound, and a cap hit must reach a person, not only the janitor's log.
// Its accounts file is the one thing that widens what it may delete: a file it refused, or one whose
// accounts differ from the bridge's own registration, is said here instead of files quietly waiting.
import type { JanitorView } from "./mirror.ts";

export type JanitorState =
  | { state: "none" }
  | { state: "off" }
  | { state: "noToken" }
  | { state: "refused"; problem: string }
  | { state: "mismatch" }
  | { state: "capHit"; capHitAt: number; cap: number | null; hourLimited: number }
  | { state: "ok"; cap: number | null; dayDeleted: number; dayRefused: number };

const DAY_MS = 86_400_000;

/** `relayAnswered`: the bridge's door answered its status (else nothing is known: "none"). */
export function janitorState(relayAnswered: boolean, v: JanitorView | null | undefined, now: number): JanitorState {
  if (!relayAnswered) return { state: "none" };
  if (!v) return { state: "off" };
  if (v.accountsProblem) return { state: "refused", problem: v.accountsProblem };
  if (!v.matches) return { state: "mismatch" };
  if (v.capHitAt !== null && now - v.capHitAt < DAY_MS) return { state: "capHit", capHitAt: v.capHitAt, cap: v.cap, hourLimited: v.hour.limited };
  if (!v.ready) return { state: "noToken" };
  return { state: "ok", cap: v.cap, dayDeleted: v.day.deleted + v.day.gone, dayRefused: v.day.notOurs };
}

/** The card's sentence, and whether it is a warning — amber exactly where the Doctor's row is
 *  (config/doctor.mjs discord.janitor): no janitor, or no usable token, warns only while the mirror is
 *  on, because only then are copied files waiting on it. */
export function janitorWords(j: JanitorState, mirrorOn: boolean): { warn: boolean; text: string } | null {
  switch (j.state) {
    case "none": return null;
    case "off": return { warn: mirrorOn, text: "The Discord bridge's media janitor is not set up: copied files whose message was removed wait here until it is." };
    case "noToken": return { warn: mirrorOn, text: "The media janitor runs but has no usable homeserver token (or address): copied files whose message was removed wait here." };
    // The reason is the janitor's own sentence (it names the file itself, often with its own brackets).
    case "refused": return { warn: true, text: `The media janitor deletes nothing until its accounts file is fixed: ${j.problem}.` };
    case "mismatch": return { warn: true, text: "The media janitor's accounts file is out of date: it does not name the bridge's accounts as the bridge's own registration does. Copied files will wait by hand until it is written again from the registration." };
    case "capHit": return { warn: true, text: `The media janitor's cap (${j.cap ?? "?"} removals an hour) was hit at ${new Date(j.capHitAt).toISOString().slice(0, 16).replace("T", " ")} UTC: the rest wait and are tried again. More removals than a forum makes — check the bridge.` };
    case "ok": return { warn: false, text: `The media janitor removes copied files (at most ${j.cap ?? "?"} an hour): ${j.dayDeleted} removed and ${j.dayRefused} refused in the last day.` };
  }
}
