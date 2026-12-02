// How the composer's refusal note fits its field (ChatComposerField RefusalNoteLine), as two pure
// rules so they can be run without a layout engine. The field's width depends on the chat text
// size (a setting), the row's controls and the platform's name, so nothing here is a breakpoint.
//
// `.ts` extensions: node --test imports this.

/**
 * Which of the note's forms to show (widths longest first, as measured), or -1 for none.
 * A form shows only WHOLE. With a button beside it (`hasAction`) the button names the platform and
 * the fix, so when no form fits the words are left out rather than cut to a stub ("Twit…" at
 * 390 px, task 83). Without one the words are the only carrier: the shortest stays and may truncate.
 */
export function pickNoteForm(widths: readonly number[], avail: number, hasAction: boolean): number {
  const found = widths.findIndex((w) => w <= avail);
  if (found >= 0) return found;
  return hasAction ? -1 : widths.length - 1;
}

/**
 * The scale for the button's label: 1 when its natural width fits the room it has, else the
 * factor that makes it fit — the label is drawn smaller, never clipped. 1 when nothing was
 * measured (no layout yet).
 */
export function actionLabelScale(natural: number, avail: number): number {
  if (natural <= 0 || avail <= 0 || natural <= avail) return 1;
  return Math.floor((avail / natural) * 1000) / 1000;
}
