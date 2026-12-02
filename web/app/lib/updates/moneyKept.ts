// The money kept during the last update (task 79), for Admin Panel → Updates: the counts each
// service's money hold writes (money-status/<service>/status.json, config/money-journal.mjs) — the
// site's own (BB_MONEY_STATUS_DIR) and stream-api's, mounted read-only (BB_MONEY_STATUS_PEER_DIR).
// Counts only: the site is never given stream-api's journal lines. The same files `blackbranch
// status` reads for its "money kept" line, in the same words.
import fs from "node:fs";
import path from "node:path";

export type MoneyKept = {
  /** Kept during the last update (both services). */
  kept: number;
  applied: number;
  /** Kept and not applied yet (a line that is retried, or one this release cannot read). */
  waiting: number;
  /** The last event kept (ISO), or null. */
  lastAt: string | null;
  /** The front door is closed now (an update is running): what is kept is applied once it opens. */
  doorClosed: boolean;
  /** Lines still on disk a person must look at: not written by this install (never applied), or held
   *  because their "applied" mark was not believed and they have no key to dedup on. */
  notOurs: number;
  /** "Applied" marks not believed during the last, FINISHED update: history (every payment was still
   *  applied once), never an alarm. */
  resolvedMarks: number;
  /** Services whose journal key is not usable (as they found it at start): "web (missing)", … */
  keyProblems: string[];
};

const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);

/** The counts, or null where there is no counts folder (not a bundle install). */
export function moneyKeptNow(env: NodeJS.ProcessEnv = process.env): MoneyKept | null {
  const dirs = [env.BB_MONEY_STATUS_DIR || "", env.BB_MONEY_STATUS_PEER_DIR || ""].filter(Boolean);
  if (!dirs.length) return null;
  const out: MoneyKept = { kept: 0, applied: 0, waiting: 0, lastAt: null, doorClosed: false, notOurs: 0, resolvedMarks: 0, keyProblems: [] };
  for (const dir of dirs) {
    try {
      const k = JSON.parse(fs.readFileSync(path.join(dir, "key.json"), "utf8")) as Record<string, unknown>;
      if (k && k.ok === false) {
        const who = typeof k.writer === "string" && /^[a-z-]{1,20}$/.test(k.writer) ? k.writer : "a service";
        const why = typeof k.problem === "string" && /^[a-zA-Z0-9 _.-]{1,40}$/.test(k.problem) ? k.problem : "not usable";
        out.keyProblems.push(`${who} (${why})`);
      }
    } catch { /* no key state: nothing to say */ }
    let s: Record<string, unknown> | null = null;
    try { s = JSON.parse(fs.readFileSync(path.join(dir, "status.json"), "utf8")) as Record<string, unknown>; } catch { s = null; }
    if (!s || typeof s !== "object") continue;
    out.kept += num(s.kept);
    out.applied += num(s.applied);
    // A finished update's counts carry doneAt: nothing of it waits.
    if (!s.doneAt) { out.waiting += num(s.waiting); out.notOurs += num(s.notOurs) + num(s.markHeld); }
    else out.resolvedMarks += num(s.forgedMarksResolved);
    if (typeof s.lastAt === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(s.lastAt) && (!out.lastAt || s.lastAt > out.lastAt)) out.lastAt = s.lastAt;
  }
  try { out.doorClosed = Boolean(env.BB_DOOR_DIR) && fs.existsSync(path.join(env.BB_DOOR_DIR as string, "closed")); } catch { out.doorClosed = false; }
  return out;
}

/** The one sentence the Updates page shows, or null when nothing was kept. `tone`: how it is shown. */
export function moneyKeptWords(m: MoneyKept | null): { text: string; tone: "ok" | "warn" | "muted" } | null {
  if (!m) return null;
  if (m.notOurs > 0) {
    return { text: `${m.notOurs} payment line${m.notOurs === 1 ? "" : "s"} in the server's journal need${m.notOurs === 1 ? "s" : ""} a person: not written by this install (never applied), or held because applying ${m.notOurs === 1 ? "it" : "them"} again could count ${m.notOurs === 1 ? "it" : "them"} twice. On the server run: sudo blackbranch status`, tone: "warn" };
  }
  if (m.keyProblems.length && !(m.waiting > 0)) {
    return { text: `Payments that arrive during the next update will be refused (their senders send them again) until the journal key is readable: ${m.keyProblems.join(", ")}. On the server run: sudo blackbranch render, then sudo blackbranch restart stream-api and sudo blackbranch restart web`, tone: "warn" };
  }
  if (m.waiting > 0) {
    return m.doorClosed
      ? { text: `${m.waiting} payment event${m.waiting === 1 ? "" : "s"} kept so far while the site shows "Updating" — each is added once the update has finished.`, tone: "muted" }
      : { text: `${m.waiting} payment event${m.waiting === 1 ? "" : "s"} kept during the last update ${m.waiting === 1 ? "is" : "are"} still waiting to be added (${m.applied} of ${m.kept} added). The site tries again every few seconds; if this stays, on the server run: sudo blackbranch logs stream-api and sudo blackbranch logs web`, tone: "warn" };
  }
  const history = m.resolvedMarks > 0 ? ` ${m.resolvedMarks} "applied" mark${m.resolvedMarks === 1 ? " was" : "s were"} not believed during it; every payment was still added once.` : "";
  if (m.kept === 1) return { text: `1 payment event arrived while the site showed "Updating": it was added once, and celebrated after the site opened.${history}`, tone: "ok" };
  if (m.kept > 1) return { text: `${m.kept} payment events arrived while the site showed "Updating": all ${m.applied} added, each once, and celebrated after the site opened.${history}`, tone: "ok" };
  return null;
}
