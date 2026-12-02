// The Mod Panel's places, as data: Display · Automod queue · Slow mode · Purge in ONE place,
// "Chat controls", plus Bans (kept on purpose — the user card's shield opens it), then the places
// the install's plugin adds (app/lib/plugins/mod.ts), last.
// Pure, so node --test can read it and prove no label is also an Admin Panel label: the plugin's
// places come in as a parameter, never by import.
import type { PanelPlace } from "../../lib/panelSearch.ts";

const MOD_PLACES = [
  { key: "chat", label: "Chat history", words: "messages search jump inspect scores platforms emotes follow" },
  // "History", named so no label is in both panels: the Admin Panel has "Payment history".
  { key: "history", label: "Mod history", words: "log actions bans timeouts deletes propagation retry" },
  { key: "bans", label: "Bans", words: "timeout ban unban active" },
  { key: "reports", label: "Reports", words: "reported flagged users messages viewers complaints resolve" },
  { key: "controls", label: "Chat controls", words: "display show deleted messages struck slow mode cooldown rate automod queue held flagged marks blacklist whitelist words hosts ai purge remove hours" },
  { key: "lockdown", label: "Lockdown", words: "raid signups cross-posting account age ingest sub only expiry" },
  { key: "identity", label: "Identity links", words: "merge link accounts canonical" },
] as const;

/** One of the product's own places. */
export type ProductModPlace = (typeof MOD_PLACES)[number]["key"];
/** A place in the panel: a product key, or a key a plugin place registered (isModPlace checks). */
export type ModPlace = string;

/** What the layout needs of a plugin's place (app/lib/plugins/types.ts ModPanelEntry). */
export type ModPluginPlace = { key: string; label: string; words?: string };

/** Where a user card's shield opens the panel: Bans, with the person prefilled (Purge too). */
export const MOD_TARGET_PLACE: ProductModPlace = "bans";

/** The panel's places in rail order: the product's, then each plugin place whose key and label
 *  are not already taken (a plugin cannot shadow a product place, or another plugin place). */
export function modPlaces(plugin: readonly ModPluginPlace[] = []): { key: ModPlace; label: string; words: string; plugin: boolean }[] {
  const out: { key: ModPlace; label: string; words: string; plugin: boolean }[] = MOD_PLACES.map((p) => ({ key: p.key, label: p.label, words: p.words, plugin: false }));
  for (const p of plugin) {
    if (out.some((o) => o.key === p.key || o.label.toLowerCase() === p.label.toLowerCase())) continue;
    out.push({ key: p.key, label: p.label, words: p.words ?? "", plugin: true });
  }
  return out;
}

export function isModPlace(s: string | null | undefined, plugin: readonly ModPluginPlace[] = []): s is ModPlace {
  return modPlaces(plugin).some((p) => p.key === s);
}

/** The places a search matches: name or words. An empty query matches all. */
export function modSearch(query: string, plugin: readonly ModPluginPlace[] = []): ModPlace[] {
  const q = query.trim().toLowerCase();
  return modPlaces(plugin).filter((p) => !q || `${p.label} ${p.words}`.toLowerCase().includes(q)).map((p) => p.key);
}

/** The Mod Panel places a query matches, for the Admin Panel's search. An
 *  empty query lists nothing. */
export function searchModPlaces(query: string, plugin: readonly ModPluginPlace[] = []): PanelPlace[] {
  if (!query.trim()) return [];
  const places = modPlaces(plugin);
  return modSearch(query, plugin).map((key) => ({ panel: "mod", id: key, label: places.find((p) => p.key === key)!.label }));
}
