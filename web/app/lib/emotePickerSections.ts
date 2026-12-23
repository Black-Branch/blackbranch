// Headless section builder for EmotePicker's Emote tab. Extracted so the order is unit-testable
// without mounting the portal picker. One list, no source selector — the sources are sections, top to
// bottom: Frequent, the site channel's emotes, the emotes the person carries from their linked
// Twitch (one section per owning channel, then unresolved owners), 7TV, BTTV, FFZ, and Twitch's
// default (global) emotes last.
// Empty sections are omitted here, not hidden by the component, so the label sequence IS the
// rendered sequence.

import type { EmoteMap } from "./emoteMap";
import { emoteQuery } from "./emoteSearch.ts";
import { groupPersonalEntries } from "./personalEmotes.ts";
import { emoteUrlOnHost } from "./emoteRes.ts";

type Provider = "7tv" | "bttv" | "twitch" | "ffz";
export type PickerSection = { key: string; label: string | null; items: Array<[string, string]> };

// Labels when a name is missing — neutral nouns, never a hardcoded owner name
// (no owner hardcoding).
const CHANNEL_LABEL_FALLBACK = "Channel emotes";
const OTHER_CHANNELS_LABEL = "Other channels";
const GLOBALS_LABEL = "Twitch globals";

function detectProvider(url: string): Provider {
  if (emoteUrlOnHost(url, "cdn.7tv.app")) return "7tv";
  if (emoteUrlOnHost(url, "cdn.betterttv.net")) return "bttv";
  if (emoteUrlOnHost(url, "jtvnw.net")) return "twitch";
  return "ffz";
}

const byName = (list: Array<[string, string]>) =>
  list.sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()));

export function buildPickerData(args: {
  emotes: EmoteMap;      // the site catalog — NOT the merged input map
  personal: EmoteMap;
  recent: string[];
  search: string;
  /** Channel name labeling the SITE channel's group (from /api/emotes/meta). */
  channelLabel: string | null;
}): PickerSection[] {
  const { emotes, personal, recent, search, channelLabel } = args;
  const byCat: Record<Provider, Array<[string, string]>> = { "7tv": [], bttv: [], twitch: [], ffz: [] };
  for (const [name, info] of Object.entries(emotes)) byCat[detectProvider(info.url)].push([name, info.url]);
  // The catalog's ONLY Twitch emotes are the channel set (the manifest excludes
  // Twitch globals by decision), so byCat.twitch IS the site channel's group.
  const groups = groupPersonalEntries(emotes, personal);
  const site = channelLabel?.toLowerCase() ?? null;
  // A personal emote owned by the SITE channel belongs in the site channel's
  // group, not a duplicate group of the same name below it.
  const siteChannelExtras = site === null ? [] : groups.channels.find(([c]) => c.toLowerCase() === site)?.[1] ?? [];
  const otherChannels = site === null ? groups.channels : groups.channels.filter(([c]) => c.toLowerCase() !== site);

  const q = emoteQuery(search);
  const recentItems = q ? [] : recent
    .map((n) => [n, emotes[n]?.url ?? personal[n]?.url] as [string, string | undefined])
    .filter((e): e is [string, string] => Boolean(e[1]));
  const recentSet = new Set(recentItems.map(([n]) => n));
  const shown = (list: Array<[string, string]>) =>
    list.filter(([n]) => !recentSet.has(n) && (!q || n.toLowerCase().includes(q)));

  return [
    { key: "recent", label: "Frequent", items: recentItems },
    { key: "twitch-channel", label: channelLabel ?? CHANNEL_LABEL_FALLBACK, items: shown(byName([...byCat.twitch, ...siteChannelExtras])) },
    ...otherChannels.map(([c, list]): PickerSection => ({ key: `pch:${c}`, label: c, items: shown(list) })),
    { key: "pch-other", label: OTHER_CHANNELS_LABEL, items: shown(groups.other) },
    { key: "7tv", label: "7TV", items: shown(byName(byCat["7tv"])) },
    { key: "bttv", label: "BTTV", items: shown(byName(byCat.bttv)) },
    { key: "ffz", label: "FFZ", items: shown(byName(byCat.ffz)) },
    { key: "pch-globals", label: GLOBALS_LABEL, items: shown(groups.globals) },
  ].filter((s) => s.items.length > 0);
}
