# Design standard — text, controls, spacing

How big text is, what a control looks like, and how far apart things sit. Colours are the semantic
roles in `web/app/globals.css` (`scripts/check-tokens.mjs` enforces those too).

## Text scale

One list. Nothing outside it.

| Use | Class | Size |
|---|---|---|
| Tiny labels, counts, units | `text-3xs` | 10px |
| Section titles, hints, small print | `text-2xs` | 11px |
| Interface text: labels, controls, menus | `text-xs` | 12px |
| Body text in panels and cards | `text-sm` | 14px |
| Reading text (about, legal, error pages) | `text-base` | 16px |
| Headings | `text-lg` … `text-3xl` | 18–30px |
| Anything that must grow with the viewer's chat text size | `text-chat-xs` / `sm` / `md` / `lg` (or `var(--text-chat-*)` inline) | relative |

- **Nothing below 10px.** It is not readable on a phone.
- `em` sizes are allowed: they are relative to their parent on purpose (code spans, captions in rich text).
- In CSS, `font-size` takes one of the scale's values (px or the same rem), `var()`, `em`, `%` or `calc()`.

**The build refuses anything else** (`web/scripts/check-tokens.mjs`, tested by `check-tokens.test.mjs`):

- `raw-text-size` — a one-off Tailwind size such as `text-[13px]` or `text-[0.8rem]`.
- `raw-inline-font-size` — `fontSize: 13`, `fontSize: "13px"` or a rem literal in an inline style.
- `raw-css-font-size` — a CSS `font-size` literal that is not on the scale.

Exempt, with the reason in the script: the OBS credit overlay (drawn on a fixed 1920×1080 broadcast
canvas), `opengraph-image.tsx` (rendered to a PNG with no stylesheet) and `global-error.tsx` (renders
when the stylesheet may not have loaded). A genuinely new size means adding it to the scale here and to
`SCALE_PX` in the script — on purpose, in one commit.

## Controls

All settings-style controls come from `web/app/components/SettingsControls.tsx`. Build new ones from
these, not by hand.

- **Selected is always light fill with dark content** — `bg-strong` + `text-on-accent`. A switch that is
  on, the chosen option, the filled part of a slider and the selected saved look all use it. Off /
  unselected is the dark control colour.
- **Height:** every control is 24px (`h-6`); every row is at least 28px (`min-h-7`).
- **Labels:** a slider's label sits in a 112px column (`w-28`) and truncates with the full text as a
  tooltip — it never wraps. Other rows keep the label to at most half the row.
- **`FIELD`** — the one field style for text boxes, the colour hex box and the font picker: 24px,
  `surface-2` fill, `edge` border, 6px radius, a focus ring.
- **Slider** — the `ui-range` class (in `globals.css`): 4px track, filled part in `strong`, 14px light
  thumb. The readout is one fixed-width box with the unit inside it, so every track ends at the same
  place. A word readout ("Auto") is one short word, never explained on the page (no explainer text:
  task 101).
- **`Toggle`** — a 36×20 switch: on = light track + dark knob, off = dark track + light knob.
- **`Choice`** — one segmented track for any pick-one row (weights, formats, styles). It wraps inside
  its track only when the options do not fit.
- **Focus:** every control shows a visible ring (`edge-bright`) when reached by keyboard.

The video player's volume slider keeps its own look: it sits on video.

## Spacing

For settings-style lists (the settings menu now; other lists as they are touched):

| Between | Gap |
|---|---|
| A label and its control | 8px |
| One row and the next | 4px |
| A section title and its first row | 6px |
| One section and the next | 16px |

## Rows: the density scale

A person's line of text and the gaps around it come from ONE set of tokens in `web/app/globals.css`
(`:root`, declared again in the community's phone scope). The Community row and the channel list read
them now; the DM list and the live chat move onto them in later slices instead of being tuned one
page at a time. The ratios are Discord's, measured side by side at 390px.

| Token | Is | At a 16px body |
|---|---|---|
| `--text-row-body` | the reading size itself (the chat / Community text size) | 16px |
| `--text-row-name` | a step under the body (× 0.9375) | 15px |
| `--text-row-meta` | the time: × 0.75 × Timestamps › Size, never under 10px | 12px |
| `--gap-message` | between two of one person's lines (× 0.1875) | 3px |
| `--gap-person` | before the next person (× 1.25) | 20px |
| `--text-row-label` | a list's section label, e.g. a channel category (× 0.75, no Timestamps multiplier) | 12px |
| `--gap-row` | between two rows of a list (fixed) | 12px |

- A person's lines pack: **Text › Message gap** adds space before a new person only, never between
  one person's lines.
- **The channel list** (`.mx-channel-row`, `.mx-channel-cat` in `globals.css`): a row is one line of
  `--text-row-body` at line height 1.25 plus `--gap-row` (Discord's 32px pitch at 16px), on touch
  too: no 44px floor for edge-to-edge list rows (Discord's own are ~32px).
  Unread = a semibold name and the dot; muted = `text-faint`, with only a mention marked.
- **The forum** (the Forums tab, and the post cards in the Community's forum view) reads the same
  scale, measured against Reddit's mobile web: a post title is `--text-row-body` semibold at line
  height 1.25, the preview and the thread's text `--text-row-name`, the author line, tags and the
  vote / comment row `--text-row-label`, and replies sit one `--gap-person` apart. The Forums tab
  carries the Community's phone scope (`.mx-scope`), so on a phone it follows Community text like
  the rest of the Community. Vote arrows, the thread's back / close and "Sign in to reply" are never
  under a 24px tap box.
- On a phone the Community composer's controls are the 44px tap target and its bar is them plus 2px a
  side (the community's phone scope; the live chat's composer keeps its own terms).
