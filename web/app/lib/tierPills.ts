// Tier descriptors → colored pills on the user card.
//
// The card shows up to three stream-derived descriptors ("Constant | Dumb |
// Chatter"), plus the install plugin's one pill. Rendered as one grey
// run separated by pipes, a warning would read exactly as loud as praise — the
// information there but carrying no weight.
//
// Mapping tone here rather than inline in the component keeps it pure and
// testable, and makes the editorial choices reviewable in one place. The
// vocabulary is closed and comes from stream-api's aggregate refresh:
//
//   intelligence  Smart | Average | Dumb
//   regularity    Constant | Consistent | Familiar | Stranger
//   word count    Writer | Chatter | Reactor
//
// The plugin's pill brings its own tone (ProfileExtras.descriptor.tone): its
// values are the plugin's vocabulary, which the product does not know (no
// scorer, no labels).
//
// Deliberate editorial calls:
//   • Nothing here is danger-red. "Dumb" is a percentile bucket, not an accusation
//     — flagging it red would put a mod in a punitive frame over a statistic.
//   • Unknown values fall back to neutral rather than throwing: these strings
//     come from a SQL CASE that has changed before and will change again.

export type PillRole = "positive" | "caution" | "danger" | "info" | "neutral";

const ROLES: Record<string, PillRole> = {
  // Intelligence — a percentile bucket. See note above: not red.
  Smart: "positive",
  Average: "neutral",
  Dumb: "caution",
  // Regularity — how reliably they show up. Being here a lot is a good thing.
  Constant: "positive",
  Consistent: "info",
  Familiar: "neutral",
  Stranger: "neutral",
  // Word count — a style, not a ranking.
  Writer: "info",
  Chatter: "neutral",
  Reactor: "neutral",
};

/** Tone for a descriptor. Unknown strings are neutral, never an error. */
// @test-only exported for userCard.test.ts (the product tones) and a site plugin's test (that it colours none of its labels); the card reaches it through tierChips.
export function pillRole(label: string): PillRole {
  return ROLES[label] ?? "neutral";
}

// Tailwind class pairs per role. Hue utilities (emerald/amber/red/…) are used
// rather than the semantic surface tokens because the design system's ladder is
// deliberately achromatic — it has no "danger" rung — and this file follows the
// convention already established by the card's Reach chips.
const CLASSES: Record<PillRole, string> = {
  positive: "bg-emerald-500/15 text-emerald-300",
  caution: "bg-amber-500/15 text-amber-300",
  danger: "bg-red-500/15 text-red-300",
  info: "bg-sky-500/15 text-sky-300",
  neutral: "bg-surface-2 text-body-dim",
};

/** Pill classes for a tone. */
export function pillClasses(role: PillRole): string {
  return CLASSES[role];
}

/** One pill on the card: its text and its tone. */
export type TierChip = { text: string; role: PillRole };

/**
 * The card's descriptor list, in display order:
 * regularity | the plugin's descriptor | intelligence | word count.
 *
 * Extracted from the component so the ordering is pinned by tests. There is no
 * support pill: the card never ranks a person by what they have paid in total.
 * `descriptor` is the install plugin's pill with the plugin's own tone
 * (app/lib/plugins/profile.ts), null for none.
 */
export function tierChips(d: {
  regularityTier?: string | null;
  intelligenceTier?: string | null;
  wordCountTier?: string | null;
}, descriptor: { value: string; role: PillRole } | null): TierChip[] {
  const tier = (text: string): TierChip => ({ text, role: pillRole(text) });
  const chips: TierChip[] = [];
  if (d.regularityTier) chips.push(tier(d.regularityTier));
  if (descriptor !== null) chips.push({ text: descriptor.value, role: descriptor.role });
  if (d.intelligenceTier) chips.push(tier(d.intelligenceTier));
  if (d.wordCountTier) chips.push(tier(d.wordCountTier));
  return chips;
}
