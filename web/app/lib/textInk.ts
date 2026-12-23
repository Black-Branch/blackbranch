// Text that reads on whatever a viewer paints behind it.
//
// The site's text ladder (globals.css @theme: strong … faint, the accent, on-accent) was designed for
// ONE background, the untouched near-black page. Four surfaces under it are a viewer's own colours:
// the page gradient (Background 1 → 2), the panel bars and the chat body (Tint at its strengths over
// the page), the pop-up glass (Pop-up colour at its opacity over the page) and the cards (Card colour).
// On a mid-tone or light pick the fixed ladder fell under the page itself — "faint" on a #3a4858 page
// was 1.12:1.
//
// ONE rule for every surface (inkProps): the ink is black or white, whichever reads better on the
// whole surface (both gradient ends, with the 4 % card fill a reading block sits on), and each text
// role is the design's own colour moved toward that ink by the least amount that holds its floor on
// every point of the surface:
//   - reading text — strong, heading, body, body-dim, secondary, muted, the accent (links) and the
//     label on a filled accent or strong fill — holds 4.5:1 (WCAG 2 AA, small text);
//   - faint holds 3:1 (WCAG non-text contrast): it is the decorative rung — separator dots, a
//     disabled mark — and is never used for a sentence.
// On a dark surface the design's colours are the starting point (an untouched site keeps today's
// look: only faint brightens, from 1.7:1 to its floor); on a light one the ink is black and each rung
// starts as the ink mixed toward the surface by the share the cards always used (heading 94 … faint
// 35). At the hardest mid-tone the best ink reads 4.58:1, so every reading rung meets AA there too —
// the ladder simply closes up toward the ink; it can never fall under the floor.
//
// inkProps is the ONE copy: the settings registry calls it, and app/layout.tsx's pre-paint runs the
// same function's source (INK_SCRIPT), so a reload paints the colours the hydrator would. It must stay
// self-contained (no imports, no outer names, no template literals): its text is the script.
// The same rule covers what is drawn IN a text colour: the page's own colour (foreground — what a
// line with no text class and every currentColor icon inherits), the platform marks (their palette
// colour where it holds 3:1, else the ink) and the status shades (Tailwind's red … sky, the hue kept,
// moved toward the ink until words hold 4.5:1 and a 500 dot 3:1; written only where they do not).
// A colour a person picks for their OWN text (chat text, timestamps, names, mentions) is never
// touched: those are separate properties, not this ladder.

// The text roles, in the order inkProps writes them (`--ink-<scope>-<role>`).
const INK_ROLES = ["strong", "heading", "body", "body-dim", "secondary", "muted", "faint", "accent", "on-accent", "foreground"];
/** The surfaces, each its own scope in globals.css "Readable text": four a viewer colours, the site's
 *  own opaque fills ("fixed", "raised"), and a picked card colour.
 *  @test-only textInk.test.ts walks every scope's stylesheet block and every scope's output. */
export const INK_SCOPES = ["page", "bar", "panel", "glass", "fixed", "raised", "card"] as const;

/** What the surfaces are made of, already resolved: alphas after the Transparency switch and the
 *  phone's solid glass. Colours are #rgb / #rrggbb; cardColor "" = no card colour (today's card). */
export interface InkInput {
  bgStart: string;
  bgEnd: string;
  panelTint: string;
  barAlpha: number;
  bodyAlpha: number;
  glassColor: string;
  glassAlpha: number;
  cardColor: string;
  /** Platform colours (Colours › Platform colours): the site's set, or the platforms' own. */
  palette?: string;
}

/** The design's own colours (globals.css @theme, as sRGB — textInk.test.ts converts the stylesheet's
 *  oklch and pins these), each role's floor, and the share of ink a rung starts at on a LIGHT surface. */
export const INK_DESIGN = {
  roles: INK_ROLES,
  // foreground: the page's own text colour (globals.css body, --foreground): what a line with no
  // text class, and every icon drawn in currentColor, inherits.
  dark: ["#ffffff", "#f4f4f5", "#e4e4e7", "#d4d4d8", "#9f9fa9", "#80808b", "#3f3f46", "#99c1f1", "#18181b", "#ededed"],
  floor: [4.5, 4.5, 4.5, 4.5, 4.5, 4.5, 3, 4.5, 4.5, 4.5],
  light: [100, 94, 88, 84, 76, 70, 35, -1, -1, 92],
  // Platform marks: each palette's colours (lib/platformColors.ts, pinned). A mark keeps its colour
  // where it holds 3:1 on the surface, and takes the surface's ink where it does not.
  marks: { twitch: "#e697ce", youtube: "#c06060", tiktok: "#69c9d0", discord: "#5865f2", kick: "#7dd9a8", native: "#a5c8f7", kofi: "#29abe0", patreon: "#ff6155", streamlabs: "#5de8df" } as Record<string, string>,
  brandMarks: { twitch: "#9146FF", youtube: "#FF0000", kick: "#53FC18", tiktok: "#FE2C55", discord: "#5865F2" } as Record<string, string>,
  // Status colours: Tailwind's own shades as sRGB (node_modules/tailwindcss/theme.css, pinned). The
  // 100–400 shades are words (4.5:1), the 500s are dots and marks (3:1).
  status: {
    "red-100": "#ffe2e2",
    "red-200": "#ffc9c9",
    "red-300": "#ffa2a2",
    "red-400": "#ff6467",
    "red-500": "#fb2c36",
    "rose-100": "#ffe4e6",
    "rose-200": "#ffccd3",
    "rose-300": "#ffa1ad",
    "rose-400": "#ff637e",
    "rose-500": "#ff2056",
    "amber-100": "#fef3c6",
    "amber-200": "#fee685",
    "amber-300": "#ffd230",
    "amber-400": "#ffb900",
    "amber-500": "#fe9a00",
    "yellow-100": "#fef9c2",
    "yellow-200": "#fff085",
    "yellow-300": "#ffdf20",
    "yellow-400": "#fdc700",
    "yellow-500": "#f0b100",
    "green-100": "#dcfce7",
    "green-200": "#b9f8cf",
    "green-300": "#7bf1a8",
    "green-400": "#05df72",
    "green-500": "#00c950",
    "emerald-100": "#d0fae5",
    "emerald-200": "#a4f4cf",
    "emerald-300": "#5ee9b5",
    "emerald-400": "#00d492",
    "emerald-500": "#00bc7d",
    "sky-100": "#dff2fe",
    "sky-200": "#b8e6fe",
    "sky-300": "#74d4ff",
    "sky-400": "#00bcff",
    "sky-500": "#00a6f4"
  } as Record<string, string>,
  // The 4 % card fill (globals.css --color-surface-1) a reading block sits on, and the panel bars'
  // own black shade (--panel-bar-shade). Both pinned against the stylesheet.
  cardFill: 0.04,
  barShade: 0.22,
  // The site's own opaque fills, which no setting moves: canvas and panel (the "fixed" scope, darkest
  // to lightest) and the raised chip (its own scope: muted on it read 3.8:1).
  fixed: ["#09090b", "#18181b"],
  raised: "#27272a",
  defaults: { bgStart: "#0c1020", bgEnd: "#08080a", panelTint: "#141828", glassColor: "#0c101c" },
};

/**
 * Every `--ink-*` property for the given surfaces: per scope `--ink-<scope>` (the ink, #000000 or
 * #ffffff — the surfaces and edges are this ink at the site's own alphas) and `--ink-<scope>-<role>`.
 * The card scope is present only while a card colour is set. Pure and deterministic.
 */
export function inkProps(i: InkInput, d: typeof INK_DESIGN): Record<string, string> {
  function rgb(h: string, fb: string): number[] {
    let s = String(h || "").trim();
    if (/^#[0-9a-fA-F]{3}$/.test(s)) s = "#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    if (!/^#[0-9a-fA-F]{6}$/.test(s)) s = fb;
    return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
  }
  function lin(x: number): number { x = x / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
  function lum(c: number[]): number { return 0.2126 * lin(c[0]!) + 0.7152 * lin(c[1]!) + 0.0722 * lin(c[2]!); }
  function over(top: number[], a: number, bot: number[]): number[] {
    const k = a < 0 ? 0 : a > 1 ? 1 : a;
    return [top[0]! * k + bot[0]! * (1 - k), top[1]! * k + bot[1]! * (1 - k), top[2]! * k + bot[2]! * (1 - k)];
  }
  // The worst contrast of a colour against a surface: a list of segments (a gradient's two ends; a
  // flat fill is a segment from itself to itself). Luminance is monotonic along an sRGB blend, so the
  // worst point of a segment is an end — unless the text's own luminance lies between the ends, where
  // some point of the gradient IS the text's luminance (1:1).
  function worst(c: number[], segs: number[][][]): number {
    const lt = lum(c);
    let w = 99;
    for (let s = 0; s < segs.length; s++) {
      const la = lum(segs[s]![0]!), lb = lum(segs[s]![1]!);
      if (lt > Math.min(la, lb) && lt < Math.max(la, lb)) return 1;
      for (let e = 0; e < 2; e++) {
        const l = e ? lb : la;
        const r = (Math.max(lt, l) + 0.05) / (Math.min(lt, l) + 0.05);
        if (r < w) w = r;
      }
    }
    return w;
  }
  function mix(a: number[], b: number[], t: number): number[] {
    return [Math.round(a[0]! * t + b[0]! * (1 - t)), Math.round(a[1]! * t + b[1]! * (1 - t)), Math.round(a[2]! * t + b[2]! * (1 - t))];
  }
  function hex(c: number[]): string {
    let s = "#";
    for (let k = 0; k < 3; k++) { const v = Math.max(0, Math.min(255, Math.round(c[k]!))); s += (v < 16 ? "0" : "") + v.toString(16); }
    return s;
  }
  // The least move from base toward ink that holds the floor everywhere on the surface; the ink
  // itself when nothing short of it does.
  function hold(base: number[], ink: number[], floor: number, segs: number[][][]): number[] {
    for (let n = 0; n <= 100; n++) {
      const c = mix(ink, base, n / 100);
      if (worst(c, segs) >= floor) return c;
    }
    return ink;
  }
  const W = [255, 255, 255], K = [0, 0, 0];
  // Black or white, with the card fill the reading block sits on made of that same ink.
  function pickInk(segs: number[][][]): { ink: number[]; segs: number[][][] } {
    const withFill = (ink: number[]) => {
      const out = segs.slice();
      for (let s = 0; s < segs.length; s++) out.push([over(ink, d.cardFill, segs[s]![0]!), over(ink, d.cardFill, segs[s]![1]!)]);
      return out;
    };
    const sw = withFill(W), sk = withFill(K);
    return worst(W, sw) >= worst(K, sk) ? { ink: W, segs: sw } : { ink: K, segs: sk };
  }
  const out: Record<string, string> = {};
  function ladder(scope: string, segs: number[][][]) {
    const p = pickInk(segs);
    const dark = p.ink === W;
    const mid = mix(segs[0]![0]!, segs[0]![1]!, 0.5);
    const solved: number[][] = [];
    for (let r = 0; r < d.roles.length; r++) {
      if (d.roles[r] === "on-accent") continue;
      const base = dark || d.light[r]! < 0 ? rgb(d.dark[r]!, "#ffffff") : mix(p.ink, mid, d.light[r]! / 100);
      solved[r] = hold(base, p.ink, d.floor[r]!, p.segs);
    }
    // The label on a filled accent or strong fill: the design's label, held against both fills.
    const ra = d.roles.indexOf("accent"), rs = d.roles.indexOf("strong"), ro = d.roles.indexOf("on-accent");
    const fills = [[solved[ra]!, solved[ra]!], [solved[rs]!, solved[rs]!]];
    const onInk = worst(W, fills) >= worst(K, fills) ? W : K;
    solved[ro] = hold(rgb(d.dark[ro]!, "#000000"), onInk, d.floor[ro]!, fills);
    out["--ink-" + scope] = hex(p.ink);
    // A light surface (black ink) says so: the choice chips and fields drop their fixed dark fills
    // there (globals.css "Choice chips and fields"). Never written on a dark one.
    if (!dark) out["--ink-" + scope + "-light"] = hex(p.ink);
    for (let r = 0; r < d.roles.length; r++) out["--ink-" + scope + "-" + d.roles[r]] = hex(solved[r]!);
    // Platform marks (3:1, a mark): the palette's colour where it holds, else the ink.
    for (const k in marks) {
      const c = rgb(marks[k]!, "#000000");
      out["--ink-" + scope + "-pc-" + k] = worst(c, p.segs) >= 3 ? hex(c) : hex(p.ink);
    }
    // Status colours: the hue's own shade moved toward the ink until it holds (words 4.5:1, a 500
    // dot 3:1). Written only where the shade does not already hold: the stylesheet's fallback is
    // Tailwind's exact colour.
    for (const k in d.status) {
      const c = rgb(d.status[k]!, "#000000");
      const held = hex(hold(c, p.ink, /-500$/.test(k) ? 3 : 4.5, p.segs));
      if (held !== hex(c)) out["--ink-" + scope + "-" + k] = held;
    }
  }
  const marks: Record<string, string> = {};
  for (const k in d.marks) marks[k] = d.marks[k]!;
  if (i.palette === "brand") for (const k in d.brandMarks) marks[k] = d.brandMarks[k]!;
  const a = rgb(i.bgStart, d.defaults.bgStart), b = rgb(i.bgEnd, d.defaults.bgEnd);
  const tint = rgb(i.panelTint, d.defaults.panelTint), glass = rgb(i.glassColor, d.defaults.glassColor);
  ladder("page", [[a, b]]);
  const barA = over(tint, i.barAlpha, a), barB = over(tint, i.barAlpha, b);
  ladder("bar", [[over(K, d.barShade, barA), over(K, d.barShade, barB)]]);
  ladder("panel", [[over(tint, i.bodyAlpha, a), over(tint, i.bodyAlpha, b)]]);
  ladder("glass", [[over(glass, i.glassAlpha, a), over(glass, i.glassAlpha, b)]]);
  ladder("fixed", [[rgb(d.fixed[0]!, "#000000"), rgb(d.fixed[1]!, "#000000")]]);
  const raised = rgb(d.raised, "#000000");
  ladder("raised", [[raised, raised]]);
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(i.cardColor || ""))) {
    const c = rgb(i.cardColor, "#000000");
    ladder("card", [[c, c]]);
  }
  return out;
}

/** The pre-paint's copy: this module's own function, called with the design table. Used by
 *  app/layout.tsx as `var _inkProps=…;` (a JS expression, no backticks — glassSurface.test.ts). */
export function inkScript(): string {
  return "var _inkProps=(" + inkProps.toString() + "),_inkDesign=" + JSON.stringify(INK_DESIGN) + ";";
}
