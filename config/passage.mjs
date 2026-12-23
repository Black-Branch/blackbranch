// A passage of a kept transcript: one speaker's lines that follow each other, each starting within
// GAP_S of the passage's end so far. The past-stream subtitles show a passage as one block (web
// replayCaptions.ts), and the after-stream reading text is edited passage by passage (stream-api
// after-stream-text.js): ONE rule for both.
//
// Do not import this file from a package: each package carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; the package's `check:instance-schema` fails when it drifts):
//   stream-api/passage.generated.js (CommonJS)
//   web/app/lib/passage.generated.mjs (ESM)
// So this file imports NOTHING and exports ONE name.

export const PASSAGE = (() => {
  /** A speaker's next line joins their passage when it starts within this long of its end (s). */
  const GAP_S = 1.5;

  /**
   * The passages of `lines` ({ a, b } in seconds, any other fields kept), grouped by `keyOf(line)`
   * (the speaker): each { key, lines, end }, its lines in start order (a stable sort: lines that
   * start together keep their given order), `end` the latest end among them. The passages come in
   * order of their first line's start (ties: their key's first appearance).
   * @template {{ a: number, b: number }} L
   * @param {readonly L[]} lines
   * @param {(line: L) => string} keyOf
   * @returns {{ key: string, lines: L[], end: number }[]}
   */
  function passagesOf(lines, keyOf) {
    const byKey = new Map();
    for (const l of lines) {
      const k = keyOf(l);
      const list = byKey.get(k);
      if (list) list.push(l); else byKey.set(k, [l]);
    }
    const out = [];
    for (const [key, list] of byKey) {
      list.sort((x, y) => x.a - y.a);
      let p = null;
      for (const l of list) {
        if (p && l.a - p.end <= GAP_S) { p.lines.push(l); p.end = Math.max(p.end, l.b); }
        else { p = { key, lines: [l], end: l.b }; out.push(p); }
      }
    }
    // Array sort is stable: equal starts keep the order the keys first appeared in.
    return out.sort((x, y) => x.lines[0].a - y.lines[0].a);
  }

  return Object.freeze({ GAP_S, passagesOf });
})();
