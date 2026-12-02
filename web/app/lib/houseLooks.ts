// House looks — four site-wide saved looks (site.house_looks) that
// fill a viewer's EMPTY preset slots. A viewer's own look in a slot always wins;
// removing it brings the house look back.
// What a house look may carry — never the publisher's name colour, Low power or the phone
// switches — is the same rule as every saved look: app/lib/lookSides.ts lookOnly(), which the
// route runs on write AND read.
export type Look = { name: string | null; settings: Record<string, string> };
export type SlotKind = "own" | "house" | "empty";
export type SlotView = {
  kind: SlotKind;
  name: string | null;
  settings: Record<string, string> | null;
  /** A house look sits under this slot — clearing your own brings it back. */
  houseBehind: boolean;
};

export function resolveSlot(own: Look | null, house: Look | null): SlotView {
  const houseBehind = !!house;
  if (own) return { kind: "own", name: own.name, settings: own.settings, houseBehind };
  if (house) return { kind: "house", name: house.name, settings: house.settings, houseBehind };
  return { kind: "empty", name: null, settings: null, houseBehind };
}

// Selected is a light fill with dark text: it can never collide with the accent,
// which the viewer picks and which marks their own looks.
const SELECTED = "bg-strong border border-strong text-on-accent font-medium";
const TONE: Record<SlotKind, string> = {
  own: "bg-accent/25 border border-accent/40 text-strong hover:bg-accent/35",
  house: "bg-control/50 border border-edge text-body hover:bg-control/80",
  empty: "bg-raised/60 border border-transparent text-muted cursor-default",
};

/** `selected`: the current settings ARE this slot's look. `edited`: this is the
 *  slot the viewer last picked, changed since — an outline, not the fill. */
export function slotTone(kind: SlotKind, selected: boolean, edited: boolean): string {
  if (selected && kind !== "empty") return SELECTED;
  return edited && kind !== "empty" ? `${TONE[kind]} ring-1 ring-strong` : TONE[kind];
}
