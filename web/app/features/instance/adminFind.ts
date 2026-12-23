// The Admin Panel search's results: the settings, cards and places a query names, best first, each
// with the address that opens it and marks it (adminAddress.ts). Built from the layout and the
// schema's names and descriptions only — never from a value: nothing here reads the settings view.
// What this install does not show (a key not installed, an owner-only card without the owner
// plugin) is not listed.

import { INSTANCE_KEYS } from "../../lib/instanceSchema.generated.mjs";
import { KEY_GROUPS, UNPLACED, type AdminRailItem } from "./adminLayout.ts";
import { resolveAdminAddress, type ResolveOptions } from "./adminAddress.ts";
import { ON_NAMES } from "./keyRowText.ts";
import { EVERYDAY, bestMatch, nothingFound, outsideAnswers, phraseMatch, queryWords, words } from "./adminWords.ts";

export type AdminHit = {
  /** What choosing it opens (and marks). */
  address: string;
  kind: "setting" | "card" | "place";
  label: string;
  /** Where it is, in the rail's words: "System · Server settings". */
  where: string;
  /** The rail item it opens on. */
  item: string;
};

export type AdminFindResult = {
  hits: AdminHit[];
  /** Answers that point out of the panel (a person's own settings). */
  outside: string[];
  /** What to try when nothing matched — never a dead end. */
  nothing: string | null;
};

type Entry = { address: string; kind: AdminHit["kind"]; label: string; text: string; detail: string };

const KEY_INFO = new Map((INSTANCE_KEYS as readonly { key: string; label?: string; description?: string }[]).map((e) => [e.key, e]));

/** Keys no card shows because they are edited somewhere else on the site (UNPLACED says where):
 *  found with that sentence. */
const ELSEWHERE_KEYS = Object.entries(UNPLACED).filter(([, why]) => /^(edited in|arranged on)\b/.test(why)).map(([k]) => k);

function entries(rail: readonly AdminRailItem[], extra: (item: AdminRailItem) => string): Entry[] {
  const out: Entry[] = [];
  for (const it of rail) out.push({ address: it.id, kind: "place", label: it.label, text: `${it.label} ${it.group}`, detail: extra(it) });
  for (const g of KEY_GROUPS) {
    out.push({ address: g.id, kind: "card", label: g.title, text: g.title, detail: g.blurb ?? "" });
    for (const k of g.keys) {
      const e = KEY_INFO.get(k);
      // A switch renamed for what On does (ON_NAMES) is listed by its new name and found by both.
      const on = ON_NAMES[k];
      out.push({ address: k, kind: "setting", label: on?.label ?? e?.label ?? k, text: `${on?.label ?? ""} ${e?.label ?? ""} ${k.replace(/[.]/g, " ")}`, detail: on ? `${on.hint} ${e?.description ?? ""}` : e?.description ?? "" });
    }
  }
  return out;
}

/** How well a query names an entry: 0 when some meaning word matches nothing on it. */
function score(q: readonly string[], query: string, e: Entry): number {
  const everyday = EVERYDAY[e.address] ?? [];
  const phrase = everyday.some((p) => phraseMatch(query, p));
  const label = words(e.text);
  const detail = words(e.detail);
  const alias = everyday.flatMap(words);
  let total = 0;
  for (const w of q) {
    // Typos count against a name and the everyday words; a description must be matched as written.
    const best = Math.max(bestMatch(w, label) * 3, bestMatch(w, alias) * 2.5, bestMatch(w, detail, false));
    if (best === 0 && !phrase) return 0;
    total += best;
  }
  if (phrase) total += 4;
  // The whole query as the start of the name ranks first.
  if (words(e.label).join(" ").startsWith(q.join(" "))) total += 2;
  // A card or a place before each of its settings when they match alike.
  return total + (e.kind === "card" ? 0.3 : e.kind === "place" ? 0.2 : 0);
}

/** The results for a query: up to `limit` hits, the out-of-panel answers, and what to try when
 *  there is neither. `extra` gives a place's own words (adminLayout's EXTRA_WORDS). */
export function adminFind(query: string, rail: readonly AdminRailItem[], opts: ResolveOptions & { extra?: (item: AdminRailItem) => string; limit?: number } = {}): AdminFindResult {
  const q = queryWords(query);
  if (!q.length) return { hits: [], outside: [], nothing: null };
  const scored: { e: Entry; s: number; item: AdminRailItem }[] = [];
  for (const e of entries(rail, opts.extra ?? (() => ""))) {
    const s = score(q, query, e);
    if (s <= 0) continue;
    const t = resolveAdminAddress(e.address, rail, opts);
    if (t) scored.push({ e, s, item: t.item });
  }
  scored.sort((a, b) => b.s - a.s);
  const seen = new Set<string>();
  const hits: AdminHit[] = [];
  for (const { e, item } of scored) {
    if (seen.has(e.address)) continue;
    seen.add(e.address);
    hits.push({ address: e.address, kind: e.kind, label: e.label, where: `${item.group} · ${item.label}`, item: item.id });
    if (hits.length >= (opts.limit ?? 8)) break;
  }
  const outside = [
    ...outsideAnswers(query),
    ...ELSEWHERE_KEYS.filter((k) => {
      const e = KEY_INFO.get(k);
      return !!e && q.every((w) => bestMatch(w, words(e.label ?? ""), false) >= 0.9);
    }).map((k) => `${KEY_INFO.get(k)?.label ?? k}: ${UNPLACED[k]}.`),
  ];
  return { hits, outside, nothing: hits.length || outside.length ? null : nothingFound(query) };
}
