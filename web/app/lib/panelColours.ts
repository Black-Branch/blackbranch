// Panel colours, model B: one page gradient behind everything; bars and chat
// body are see-through tints over it. The gradient strings live here so the
// registry and a test share them; the layout.tsx pre-paint mirrors them by
// hand (it cannot import) and panelColours.test.ts pins the mirror.
export const BG_DIRS = ["glow", "down", "right", "diag-down", "diag-up"] as const;
export type BgDir = (typeof BG_DIRS)[number];

const A = "var(--bg-body-start)";
const B = "var(--bg-body-end)";
const GRADIENTS: Record<BgDir, string> = {
  // "glow" is the page background as it was before model B (layout.tsx body).
  glow: `radial-gradient(ellipse 140% 65% at 50% 0%, ${A} 0%, ${B} 72%)`,
  down: `linear-gradient(to bottom, ${A}, ${B})`,
  right: `linear-gradient(to right, ${A}, ${B})`,
  "diag-down": `linear-gradient(to bottom right, ${A}, ${B})`,
  "diag-up": `linear-gradient(to top right, ${A}, ${B})`,
};

export function pageGradient(dir: BgDir): string {
  return GRADIENTS[dir] ?? GRADIENTS.glow;
}

// The untouched theme's page and bar colours. The settings registry's DEFAULTS, the manifest and
// the server-rendered theme-color read them here; globals.css and the pre-paint restate them
// (statusBar.test.ts pins the stylesheet's copy).
export const PAGE_DEFAULTS = { bgStart: "#0c1020", bgEnd: "#08080a", panelTint: "#141828" } as const;

// The black shade every panel bar paints over its tint (globals.css --panel-bar-shade;
// statusBar.test.ts reads it back through statusBarColour).
const PANEL_BAR_SHADE = 0.22;

// Where the page's top-centre pixel sits on each gradient, 0 = first colour, 1 = second. glow is
// centred on the top edge and ↓ starts there; → is halfway across; a corner-to-corner gradient puts
// its 50 % line through the other two corners, so ↘'s top centre is a quarter in and ↗'s three quarters.
const TOP_CENTRE: Record<BgDir, number> = { glow: 0, down: 0, right: 0.5, "diag-down": 0.25, "diag-up": 0.75 };

function rgbOf(hex: string): [number, number, number] | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

/**
 * The colour for the phone's status and gesture bars (meta theme-color): what sits under the clock.
 * Edge to edge, that is the top panel bar — its tint at `barAlpha` over the page, under the bar
 * shade; otherwise the page's own top centre. Null when a colour is not #rrggbb.
 * The layout.tsx pre-paint mirrors this arithmetic step for step (statusBar.test.ts runs both).
 */
export function statusBarColour(o: { bgStart: string; bgEnd: string; bgDir: BgDir; panelTint: string; barAlpha: number; edge: boolean }): string | null {
  const a = rgbOf(o.bgStart), b = rgbOf(o.bgEnd), t = rgbOf(o.panelTint);
  if (!a || !b || !t) return null;
  const m = TOP_CENTRE[o.bgDir] ?? 0;
  let out = "#";
  for (let i = 0; i < 3; i++) {
    let p = a[i]! + (b[i]! - a[i]!) * m;
    if (o.edge) p = (t[i]! * o.barAlpha + p * (1 - o.barAlpha)) * (1 - PANEL_BAR_SHADE);
    out += Math.round(p).toString(16).padStart(2, "0");
  }
  return out;
}
