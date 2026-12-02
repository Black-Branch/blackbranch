// Every Admin Panel address: `/admin?at=<id>`, where the id names a PLACE (its own id in
// adminLayout's SUBS), a CARD (its KeyGroup id) or a SETTING (its key — the `data-key` on its row).
// None of the three says where the thing sits, so when the regroup moves a card to another place,
// its links still open it: the place is looked up here, from the layout, every time.
// The old `/admin/<section>?sub=<sub>` links keep working beside it (adminItemFor).
//
// Pure, so the tests can walk every card. An address never carries a value, and it resolves only
// to what this install shows: a key that is not installed, or an owner-only card on an install
// without the owner plugin, is not found (and says so) rather than opening a place that hides it.

import { INSTANCE_KEYS } from "../../lib/instanceSchema.generated.mjs";
import { KEY_GROUPS, PLACE_ALIASES, adminRail, adminItemFor, type AdminRailItem, type KeyGroup } from "./adminLayout.ts";

/** What an address opens: a place, and the card and setting on it to bring into view. */
export type AdminTarget = {
  item: AdminRailItem;
  /** The card to mark (a card address, or the card a setting sits on). */
  card: KeyGroup | null;
  /** The setting to mark. */
  key: string | null;
  /** A setting shown only while another one holds a value: the place says what shows it. */
  shownWhen: { key: string; label: string; is: readonly string[] } | null;
};

/** The shape of an address: letters, digits, dots, dashes, underscores; never a value. */
const ADDRESS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export function isAddress(s: unknown): s is string {
  return typeof s === "string" && ADDRESS.test(s);
}

const KEY_INFO = new Map((INSTANCE_KEYS as readonly { key: string; label?: string; surface?: string }[]).map((e) => [e.key, e]));

/** The place a key edited on its own page (the AI pages, the rig) lives on, by the key's first part. */
const SURFACE_PLACE: Readonly<Record<string, string>> = {
  ai: "models", bot: "bot", automod: "automod", helpdesk: "helpdesk", memory: "embeddings", rig: "obs",
};

export type ResolveOptions = {
  /** Whether this install has a key (the owner plugin's keys exist only with it). */
  installed?: (key: string) => boolean;
  /** An install with the owner plugin: its owner-only cards exist. */
  ownerPlugin?: boolean;
};

/** What an address opens on this install, or null when it names nothing here. */
export function resolveAdminAddress(at: string, rail: readonly AdminRailItem[] = adminRail(), opts: ResolveOptions = {}): AdminTarget | null {
  if (!isAddress(at)) return null;
  const installed = opts.installed ?? (() => true);
  const ownerPlugin = opts.ownerPlugin ?? true;
  const placeOf = (g: KeyGroup) => rail.find((x) => x.section === g.section && x.sub === g.sub) ?? null;
  const shows = (g: KeyGroup) => (ownerPlugin || !g.ownerOnly) && g.keys.some(installed);

  // A place folded into another keeps its old address (PLACE_ALIASES).
  const place = rail.find((x) => x.address === (PLACE_ALIASES[at] ?? at));
  if (place) return { item: place, card: null, key: null, shownWhen: null };

  const card = KEY_GROUPS.find((g) => g.id === at);
  if (card) {
    const item = shows(card) ? placeOf(card) : null;
    return item ? { item, card, key: null, shownWhen: null } : null;
  }

  const info = KEY_INFO.get(at);
  if (!info || !installed(at)) return null;
  const home = KEY_GROUPS.find((g) => g.keys.includes(at));
  if (home) {
    const item = shows(home) ? placeOf(home) : null;
    if (!item) return null;
    const when = home.onlyWhen?.[at];
    return { item, card: home, key: at, shownWhen: when ? { key: when.key, label: KEY_INFO.get(when.key)?.label ?? when.key, is: when.is } : null };
  }
  // A key with a page of its own: that page (it has no row to mark).
  if (info.surface === "ai" || info.surface === "rig") {
    const id = SURFACE_PLACE[info.surface === "rig" ? "rig" : at.split(".")[0] ?? ""] ?? "models";
    const item = rail.find((x) => x.address === id);
    return item ? { item, card: null, key: null, shownWhen: null } : null;
  }
  return null;
}

/** An old `/admin/<section>?sub=<sub>` link, as the address of the place it opens. */
export function legacyAddress(rail: readonly AdminRailItem[], section: AdminRailItem["section"], sub: string | null | undefined): string {
  return adminItemFor(rail, section, sub).address;
}

/** Every address this install's panel answers: each place, each card shown, each setting on one.
 *  @test-only adminAddress.test.ts round-trips every one of them through its link; the panel resolves
 *  one address at a time (resolveAdminAddress). */
export function allAddresses(rail: readonly AdminRailItem[] = adminRail(), opts: ResolveOptions = {}): string[] {
  const installed = opts.installed ?? (() => true);
  const ownerPlugin = opts.ownerPlugin ?? true;
  const cards = KEY_GROUPS.filter((g) => (ownerPlugin || !g.ownerOnly) && g.keys.some(installed));
  return [...rail.map((x) => x.address), ...cards.map((g) => g.id), ...cards.flatMap((g) => g.keys.filter(installed))];
}
