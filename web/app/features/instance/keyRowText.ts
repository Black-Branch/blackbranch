// What a settings row holds: the value it starts from, a list's add/remove, which services still run
// an old value, and how far a host-applied setting has got. Pure.

type Row = {
  key: string; label: string; kind: string; tier: string; defaultValue?: unknown;
  secret?: boolean;
  /** The schema's reload: 'restart' = a service takes the value when it starts. */
  reload?: string;
  /** The host applies it by re-rendering the homeserver's config (hostRequests.ts). */
  hostApplied?: boolean;
  stored?: { display: unknown; updatedAt?: string } | null;
  packages: readonly { package: string; known: boolean; display: unknown; source?: string | null }[];
};

/** A switch's wanted state: the saved value; with none saved, what the website reads (it applies
 *  at once), else the default. A service's own report of a restart-applied switch is what it RUNS,
 *  so it is never the answer here. */
export function desiredSwitch(k: Row): boolean {
  if (k.stored) return k.stored.display === true;
  const web = k.packages.find((p) => p.package === "web");
  if (web) return web.display === true;
  if (k.defaultValue !== undefined && k.defaultValue !== null) return k.defaultValue === true;
  return k.packages[0]?.display === true;
}

/** The value a restart brings a service to, as the page shows it (`…abcd` for a credential). */
function desiredDisplay(k: Row): unknown {
  if (k.kind === "bool") return desiredSwitch(k);
  if (k.stored) return k.stored.display;
  const web = k.packages.find((p) => p.package === "web");
  if (web) return web.display;
  return k.defaultValue ?? null;
}

/** The services still running an old value, and of which settings: every `reload: 'restart'`
 *  setting (the schema says which), compared with what each service reports it runs. The website
 *  reads its settings as it goes, so it is never waiting; a host-applied setting waits for the
 *  host, not a restart; a service whose own environment sets the value would not change on one. */
export function pendingRestarts(keys: readonly Row[]): { service: string; labels: string[] }[] {
  const by = new Map<string, string[]>();
  for (const k of keys) {
    if (k.reload !== "restart" || k.tier === "install" || k.hostApplied) continue;
    const want = JSON.stringify(desiredDisplay(k) ?? null);
    for (const p of k.packages) {
      if (p.package === "web" || !p.known || p.source === "env") continue;
      if (JSON.stringify(p.display ?? null) === want) continue;
      by.set(p.package, [...(by.get(p.package) ?? []), k.label]);
    }
  }
  return [...by].map(([service, labels]) => ({ service, labels }));
}

/** What a row holds now, as a non-secret editor shows it: the saved value; with none saved, what
 *  the website reads (else the first service that reads it), else the default. Never a secret's.
 *  The rows read it through currentList and draftOf; the help desk's picture card reads the bot
 *  account through it. */
export function currentValue(k: Row): unknown {
  if (k.secret) return null;
  if (k.stored) return k.stored.display;
  const view = k.packages.find((p) => p.package === "web") ?? k.packages[0];
  const v = view?.known ? view.display : null;
  return v ?? k.defaultValue ?? null;
}

/** A list row's items now (strings only). */
export function currentList(k: Row): string[] {
  const v = currentValue(k);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** The list after adding what was typed: comma- or space-separated, trimmed, no duplicates. The
 *  whole list is what is saved — a save replaces the stored list, so the items already there ride
 *  along. */
export function listAdd(current: readonly string[], typed: string): string[] {
  const out = [...current];
  for (const item of typed.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) if (!out.includes(item)) out.push(item);
  return out;
}

/** The list without one item. */
export function listRemove(current: readonly string[], item: string): string[] {
  return current.filter((x) => x !== item);
}

/** A text or number row's editor starts from its current value; a choice starts on it too. */
export function draftOf(k: Row): string {
  const v = currentValue(k);
  return v === null || v === undefined || typeof v === "object" ? "" : String(v);
}

/** A host-applied setting's progress after a save: the host's last render answers the save once it
 *  is no older than it. */
export function hostApplyState(k: Row, render: { ok: boolean; at: string; message: string } | null | undefined):
  { state: "none" } | { state: "applying" } | { state: "applied"; at: string } | { state: "failed"; message: string } {
  const saved = k.stored?.updatedAt ? Date.parse(k.stored.updatedAt) : NaN;
  if (Number.isNaN(saved)) return { state: "none" };
  const done = render ? Date.parse(render.at) : NaN;
  // The host's answer carries whole seconds: allow the one it rounds away.
  if (!render || Number.isNaN(done) || done < saved - 1_000) return { state: "applying" };
  return render.ok ? { state: "applied", at: render.at } : { state: "failed", message: render.message };
}

/** The five switches the schema names for switching OFF, named here for what On does (the panels
 *  redesign's rule 7). Only what the row SAYS changes: the key, what is stored and what it means
 *  stay as they are. An `invert` switch shows On while its stored value is false, and a flip stores
 *  the stored sense (switchShownOn / storedForShown); the two lists already show one switch per
 *  thing with on = offered, so only their name changes. `hint` is search words only (adminFind.ts):
 *  the schema's sentence reads in the old sense ("On = … never …"); no row shows it (task 101). */
export const ON_NAMES: Readonly<Record<string, { label: string; hint: string; invert: boolean }>> = {
  "chat.autoPin.off": { label: "Auto-pin", invert: true, hint: "On = a message with enough upvotes pins itself. Off = only a moderator pins." },
  "chat.spotlight.off": { label: "Streamer highlight", invert: true, hint: "On = an admin can click a chat message to highlight it for everyone. Off = clicking does nothing, and a highlight showing now is taken down." },
  "leaderboard.off": { label: "Leaderboard on Home", invert: true, hint: "On = Home shows the Leaderboard card." },
  "player.embedsOff": { label: "Sources the watch page offers", invert: false, hint: "Each source switched on is offered on the watch page. The Stream tab switches the same setting; the last one on stays on." },
  "leaderboard.hidden": { label: "Boards the Leaderboard offers", invert: false, hint: "Each board switched on is offered on the Leaderboard." },
};

/** The name a row shows: its On name where rule 7 renamed it, else the schema's label. */
export function rowLabel(k: { key: string; label: string }): string {
  return ON_NAMES[k.key]?.label ?? k.label;
}

/** Whether a switch shows On, from what is stored. */
export function switchShownOn(key: string, stored: boolean): boolean {
  return ON_NAMES[key]?.invert ? !stored : stored;
}

/** What to store for a switch to show `on`. */
export function storedForShown(key: string, on: boolean): boolean {
  return ON_NAMES[key]?.invert ? !on : on;
}

/** How wide a row's box is (rule 1), from its kind and what it holds now: a number a few
 *  characters; an address, a key, a list a long line; a name a third of one unless it holds more. */
export function boxWidthFor(k: { key: string; kind: string; secret?: boolean }, value: string): "number" | "short" | "long" {
  if (k.kind === "number") return "number";
  if (k.secret || ["secret", "url", "origin", "list"].includes(k.kind)) return "long";
  return value.length > 28 ? "long" : "short";
}

type GuideKey = { key: string; stored?: { display: unknown } | null; tests: readonly { ok: boolean }[]; packages: readonly { package: string; display?: unknown }[] };
type GuidePage = { steps: readonly { test?: string | null; fields: readonly { key: string }[] }[] };

/** Whether a setup guide's connection works (rule 6: its steps fold then, and stay open until):
 *  every check its steps run has passed on its last run; a guide with no check, once every field it
 *  asks for holds a value. A guide that asks for nothing never counts as done. */
export function guideDone(page: GuidePage, keys: readonly GuideKey[]): boolean {
  const byKey = new Map(keys.map((k) => [k.key, k]));
  const checks = [...new Set(page.steps.map((s) => s.test).filter((t): t is string => !!t))];
  if (checks.length) return checks.every((t) => { const ts = byKey.get(t)?.tests ?? []; return ts.length > 0 && ts.every((x) => x.ok); });
  const fields = page.steps.flatMap((s) => s.fields.map((f) => f.key));
  if (!fields.length) return false;
  return fields.every((f) => {
    const k = byKey.get(f);
    if (!k) return false;
    const v = k.stored ? k.stored.display : (k.packages.find((p) => p.package === "web") ?? k.packages[0])?.display;
    return !(v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0));
  });
}

/** The card a setup guide sits in (rule 6: after the switch, before the boxes): the card holding
 *  its module's switch, else the first card holding one of its fields — never a card that is only a
 *  switch (that card is drawn first on its own, and the guide follows it). Null: it stays where the
 *  page put it. */
export function guideCard<G extends { id: string; keys: readonly string[] }>(list: string, page: GuidePage, groups: readonly G[]): G | null {
  const cards = groups.filter((g) => !g.keys.every((k) => k.startsWith("modules.")));
  const [kind, id] = list.split(":");
  if (kind === "module") {
    const home = groups.find((g) => g.keys.includes(`modules.${id}`));
    // A switch that is a card of its own: the guide follows that card, where the page puts it.
    if (home) return cards.includes(home) ? home : null;
  }
  const fields = page.steps.flatMap((s) => s.fields.map((f) => f.key));
  return cards.find((g) => g.keys.some((k) => fields.includes(k))) ?? null;
}
