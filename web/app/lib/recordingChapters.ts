// A recording's chapters in its YouTube description: the ONE function every write of them goes
// through. Pure; the YouTube calls are streamInfoPlatforms.ts's (writeVideoChapters).
//
// The block is a line reading exactly `Chapters:` and the stamp lines under it (`H:MM:SS title` or
// `M:SS title`). Nothing visible marks a block as the site's, so the site replaces only a block the
// caller PROVES it wrote, by sending it back as `replaces`:
//   • no stamp lines in the description: the block goes at the end after one blank line;
//   • the description already holds exactly this block: unchanged;
//   • it holds exactly `replaces`, with no other stamp line anywhere: replaced in place;
//   • anything else holds chapters this call did not write (the owner's own, or his edit of the
//     site's): refused, nothing written. YouTube keeps no history, so a guess could lose his text.
// Lines are compared exactly, line ends aside; the rest of the description is kept byte for byte,
// its line ends included, and the lines added use its own line-end style.
//
// `.ts` extensions on imports: exercised under `node --test`.

export type ChaptersResult = { ok: true; description: string; changed: boolean } | { ok: false; reason: string };

const MARKER = "Chapters:";
/** YouTube's description limit, counted in bytes as the Stream info card counts it. */
const DESCRIPTION_MAX_BYTES = 5000;
const MIN_CHAPTERS = 3;
const MIN_SECONDS = 10;
const STAMP = /^(?:(\d+):([0-5]\d)|(\d{1,2})):([0-5]\d)(?:\s+(\S.*))?$/;

/** A line's start in seconds and its title, or null when the line does not start with a stamp. */
function stamp(line: string): { at: number; title: string } | null {
  const m = STAMP.exec(line.trim());
  if (!m) return null;
  const at = m[1] !== undefined ? +m[1] * 3600 + +m[2]! * 60 + +m[4]! : +m[3]! * 60 + +m[4]!;
  return { at, title: m[5]?.trim() ?? "" };
}

/** The block's lines when it keeps YouTube's chapter rules, else the reason it does not. */
function checkBlock(block: string): { lines: string[] } | { reason: string } {
  const lines = block.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < MIN_CHAPTERS) return { reason: `YouTube needs at least three chapters; the list has ${lines.length}.` };
  let prev = -1;
  for (const [i, line] of lines.entries()) {
    const s = stamp(line);
    if (!s || !s.title) return { reason: `Chapter line ${i + 1} is not a time and a title.` };
    if (/[<>]/.test(line)) return { reason: `Chapter line ${i + 1} has a < or >, which YouTube refuses.` };
    if (i === 0 && s.at !== 0) return { reason: "The first chapter must start at 0:00." };
    if (i > 0 && s.at <= prev) return { reason: `Chapter line ${i + 1} does not come after the one before.` };
    if (i > 0 && s.at - prev < MIN_SECONDS) return { reason: `Chapter line ${i} lasts under 10 seconds.` };
    prev = s.at;
  }
  return { lines };
}

/** The block's chapters (seconds from the recording's start, and a title), or null when it does not
 *  keep YouTube's chapter rules: the same check the description write makes. */
export function blockChapters(block: string): { at: number; title: string }[] | null {
  const checked = checkBlock(block);
  return "reason" in checked ? null : checked.lines.map((l) => stamp(l)!);
}

/** Why the block does not keep YouTube's chapter rules, or null when it does (blockChapters' check). */
export function blockReason(block: string): string | null {
  const checked = checkBlock(block);
  return "reason" in checked ? checked.reason : null;
}

/** Where `want` (the marker and its stamp lines) sits in `lines` with every stamp line of the
 *  description inside it; -1 when it is not there, or other stamp lines are anywhere else. */
function provenAt(lines: readonly string[], stamps: readonly number[], want: readonly string[]): number {
  for (let i = 0; i + want.length <= lines.length; i++) {
    if (!want.every((w, k) => lines[i + k] === w)) continue;
    if (stamps.every((s) => s > i && s < i + want.length)) return i;
  }
  return -1;
}

/** The description with `block` written into it, or the reason it is not written. `replaces`: the
 *  block this caller wrote there before, the only chapters it may replace. */
export function applyChapters(description: string, block: string, replaces?: string): ChaptersResult {
  const checked = checkBlock(block);
  if ("reason" in checked) return { ok: false, reason: checked.reason };
  const earlier = replaces === undefined ? null : checkBlock(replaces);
  if (earlier && "reason" in earlier) return { ok: false, reason: `The earlier block: ${earlier.reason}` };
  // [line, end, line, end, …, line]: the line ends are kept as they are.
  const parts = description.split(/(\r\n|\r|\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const eol = parts[1] ?? "\n";
  const want = [MARKER, ...checked.lines];
  const stamps = lines.flatMap((l, i) => (stamp(l) ? [i] : []));
  let next: string;
  if (stamps.length === 0) {
    const sep = !description ? "" : /(\r\n|\r|\n)[ \t]*(\r\n|\r|\n)$/.test(description) ? "" : /(\r\n|\r|\n)$/.test(description) ? eol : eol + eol;
    next = description + sep + want.join(eol);
  } else if (provenAt(lines, stamps, want) >= 0) {
    return { ok: true, description, changed: false };
  } else {
    const old = earlier ? [MARKER, ...earlier.lines] : null;
    const at = old ? provenAt(lines, stamps, old) : -1;
    if (!old || at < 0) return { ok: false, reason: "The description has chapters this call did not write; nothing was changed." };
    next = [...parts.slice(0, 2 * at), want.join(eol), ...parts.slice(2 * (at + old.length - 1) + 1)].join("");
  }
  if (new TextEncoder().encode(next).length > DESCRIPTION_MAX_BYTES) {
    return { ok: false, reason: "With the chapters the description would pass YouTube's 5,000 characters." };
  }
  return { ok: true, description: next, changed: next !== description };
}
