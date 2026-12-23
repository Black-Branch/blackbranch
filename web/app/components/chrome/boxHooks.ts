// What a caller may still put on a Card, Tile, Inset or Notice: a name for assistive tech, an id,
// and `data-*` hooks (tests and a panel's own state read them). Nothing here changes how the box
// looks: there is no className and no style, so every box of a kind is drawn by one rule.
export type BoxHooks = {
  id?: string;
  "aria-label"?: string;
  [hook: `data-${string}`]: string | number | boolean | undefined;
};
