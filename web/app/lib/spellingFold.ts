// British and American spellings read as one, for the two searches (the settings search in
// settingsMenu.ts and the Admin Panel search in features/instance/adminWords.ts).
//
// Product text is American (task 93): a label says "Text color", once. A person who types
// "colour" must still land on it, so each search folds BOTH the query and the label through this
// list before comparing. The label is never written twice and the index holds no second spelling.
//
// The list is the British forms of the words the product's labels and pages use (the spelling
// gate's dictionary, web/scripts/spelling.json, holds every word; this is the short list a person
// types into a search box). Each entry is a stem, so "colours", "coloured" and "colourful" fold
// with "colour". Every stem was checked against the en_US word list (aspell-en 2020.12.07): where it
// also occurs inside an unrelated American word (organism, optimist, capitalist, finalist,
// initialism, greyhound, programmer, analyses), the entry names the endings it folds instead.
// Both sides go through the same fold, so a collision could only ever add a match, never lose one.

const FOLDS: readonly [RegExp, string][] = [
  [/colour/g, "color"], [/behaviour/g, "behavior"], [/favourite/g, "favorite"], [/honour/g, "honor"],
  [/neighbour/g, "neighbor"], [/centre/g, "center"], [/theatre/g, "theater"], [/licence/g, "license"],
  [/defence/g, "defense"], [/offence/g, "offense"], [/cancell/g, "cancel"], [/labell/g, "label"],
  [/travell/g, "travel"], [/modell/g, "model"], [/signall(?=ed|ing)/g, "signal"],
  [/grey(?!hound)/g, "gray"],
  [/catalogue/g, "catalog"], [/programme(?![dr])/g, "program"], [/judgement/g, "judgment"],
  ...["recogn", "organ", "custom", "personal", "normal", "synchron", "initial", "author", "optim", "summar",
    "priorit", "minim", "maxim", "categor", "final", "visual", "capital"].map((stem): [RegExp, string] =>
    [new RegExp(`${stem}is(?=e|ing|ation|ab)`, "g"), `${stem}iz`]),
  [/analys(?=ed|ing|e\b)/g, "analyz"],
];

/** Lower case, with every British spelling on the list folded onto the American one. */
export function foldSpelling(s: string): string {
  let t = s.toLowerCase();
  for (const [re, to] of FOLDS) t = t.replace(re, to);
  return t;
}
