// The forum mirror's words: a site post as Discord takes it, a Discord post as the site's forum
// writes one (NewPostModal.tsx's shape, so it reads the same in every client), and the few names
// Discord refuses. PURE: no I/O.
//
// 🔴 WHAT THE WORD FILTER IS: the site's word filter is a COURTESY filter against casual abuse, not
// a security boundary — chat itself misses forms the security seat listed (combining overlays,
// accents, fullwidth letters…). The mirror's job is only to be no weaker than chat. So the filter
// does not try to BE Discord's markdown parser (five differentials in one parser showed why): it
// stops a post when ANY plausible reading trips it (filterReadings, below). The one limit that
// stops on its own — brackets nested deeper than 16 — fails CLOSED. Further obfuscation forms go
// to the site-wide word-filter list (the vault's forum-discord-mirror.md), not into this file.
import { titleFromContent, tagsFromContent, FORUM_TITLE_KEY, FORUM_TAGS_KEY, FORUM_BODY_KEY } from "../matrixForum.ts";
import { FORUM_BODY, readFirst } from "../matrixNamespace.ts";
import { showsSomething } from "../sanitize.ts";

const DISCORD_CONTENT_MAX = 2000;
const DISCORD_TITLE_MAX = 100;
const CUT_NOTE = "\n… (the rest is on the site)";
const PICTURE_NOTE = "(a picture: see it on the site)";

/** A mapping row: a Discord forum tag ↔ a site tag (the site's own word, no #). */
export type TagPair = { discordTagId: string; tag: string };
const SNOW = /^\d{17,20}$/;
const SITE_TAG = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,29}$/u;

/** The mapping as stored, cleaned: well-formed pairs only, each Discord tag and site tag once. */
export function cleanTagMap(v: unknown): TagPair[] {
  if (!Array.isArray(v)) return [];
  const out: TagPair[] = [];
  const seenD = new Set<string>(), seenS = new Set<string>();
  for (const p of v.slice(0, 20)) {
    const d = (p as { discordTagId?: unknown })?.discordTagId, t = (p as { tag?: unknown })?.tag;
    if (typeof d !== "string" || !SNOW.test(d) || typeof t !== "string") continue;
    const tag = t.replace(/^#/, "").trim();
    if (!SITE_TAG.test(tag) || seenD.has(d) || seenS.has(tag.toLowerCase())) continue;
    seenD.add(d); seenS.add(tag.toLowerCase());
    out.push({ discordTagId: d, tag });
  }
  return out;
}

/** Cut `text` to `max` at the last paragraph, line or word break before it, with a note. Text
 *  under the cap is never touched.
 *  @test-only exported for its own cases; discordPost and discordComment are its callers */
export function cutTo(text: string, max: number, note = CUT_NOTE): string {
  if (text.length <= max) return text;
  const room = max - note.length;
  const head = text.slice(0, room);
  const at = Math.max(head.lastIndexOf("\n\n"), head.lastIndexOf("\n"), head.lastIndexOf(" "));
  return `${(at > room / 2 ? head.slice(0, at) : head).trimEnd()}${note}`;
}

const isHashtagLine = (l: string) => /^(#[\p{L}\p{N}_-]+\s*)+$/u.test(l.trim());

/** The words of a site post under its title: the explicit body field, else the body without its
 *  title line and its #tag line.
 *  @test-only exported for its own cases; discordPost is its caller */
export function postBody(c: Record<string, unknown>): string {
  const explicit = readFirst(FORUM_BODY, (k) => (typeof c[k] === "string" && (c[k] as string).trim() ? (c[k] as string) : undefined));
  const title = titleFromContent(c);
  const raw = explicit ?? (typeof c.body === "string" ? c.body : "");
  const lines = raw.split("\n");
  if (!explicit && lines.length && (lines[0] ?? "").replace(/^#+\s*/, "").trim().toLowerCase() === title.toLowerCase()) lines.shift();
  while (lines.length && (lines.at(-1)!.trim() === "" || isHashtagLine(lines.at(-1)!))) lines.pop();
  return lines.join("\n").trim();
}

/** How a message is written to Discord: `files` = the relay carries its file itself (task 78), so
 *  the "(a picture: see it on the site)" line is not added; an older relay gets the line, as before. */
export type ToDiscord = { files?: boolean };

/** A site post (or its edit's new content) as a Discord forum post. */
export function discordPost(c: Record<string, unknown>, tagMap: TagPair[], how: ToDiscord = {}): { title: string; content: string; tags: string[] } {
  const title = titleFromContent(c).slice(0, DISCORD_TITLE_MAX);
  let body = postBody(c);
  const media = mediaOf(c);
  // An image post's body may be just the file name: no words of its own (MSC2530).
  if (media && body === media.name) body = "";
  if (!(how.files && media) && (c.msgtype === "m.image" || c.msgtype === "m.file")) body = [body, PICTURE_NOTE].filter(Boolean).join("\n\n");
  // A body that shows nothing (only characters that cannot be seen) is no body: the title stands in.
  const content = cutTo(showsSomething(body) ? body : title, DISCORD_CONTENT_MAX);
  const byTag = new Map(tagMap.map((p) => [p.tag.toLowerCase(), p.discordTagId]));
  const tags = [...new Set(tagsFromContent(c).map((t) => byTag.get(t.toLowerCase())).filter((x): x is string => !!x))].slice(0, 5);
  return { title, content, tags };
}

/** A site comment (or an edit's new content) as a Discord message. */
export function discordComment(c: Record<string, unknown>, how: ToDiscord = {}): string {
  const media = mediaOf(c);
  // The relay carries the file: the words are the caption alone (none when the body is the file name).
  if (how.files && media) return cutTo(media.caption, DISCORD_CONTENT_MAX);
  let body = typeof c.body === "string" ? c.body : "";
  // A thread reply's fallback quote (other clients) is not part of what the person wrote.
  const lines = body.split("\n");
  let i = 0;
  while (i < lines.length && lines[i]?.startsWith("> ")) i++;
  if (i > 0 && lines[i] === "") i++;
  body = lines.slice(i).join("\n").trim();
  if (c.msgtype === "m.image" || c.msgtype === "m.file" || c.msgtype === "m.video") body = [body.replace(/^\S+\.(png|jpe?g|gif|webp|mp4|webm)$/i, ""), PICTURE_NOTE].filter(Boolean).join("\n\n");
  // Nothing that shows: nothing to send (the gate refuses an empty comment; no "…" placeholder).
  return showsSomething(body) ? cutTo(body, DISCORD_CONTENT_MAX) : "";
}

/** The file of a site media event (task 78), as the room's composer writes one: `m.image`/
 *  `m.video`/`m.audio`/`m.file` with an mxc `url`. Its words are the caption — the body, when it is
 *  not just the file name (MSC2530; a bare media event has none). → null when it is no media event. */
export function mediaOf(c: Record<string, unknown>): { mxc: string; name: string; caption: string; mimetype: string | null; size: number | null } | null {
  if (!["m.image", "m.video", "m.audio", "m.file"].includes(String(c.msgtype)) || typeof c.url !== "string" || !/^mxc:\/\/[^/\s]+\/[A-Za-z0-9_-]+$/.test(c.url)) return null;
  const body = typeof c.body === "string" ? c.body : "";
  const filename = typeof c.filename === "string" && c.filename.trim() ? c.filename : null;
  const info = (c.info ?? {}) as { mimetype?: unknown; size?: unknown };
  return {
    mxc: c.url, name: (filename ?? body).slice(0, 200) || "file", caption: filename && body !== filename ? body : "",
    mimetype: typeof info.mimetype === "string" ? info.mimetype : null, size: Number.isInteger(info.size) ? (info.size as number) : null,
  };
}

/** The site's emotes in a message (task 78): each `<img data-mx-emoticon>` with an mxc picture in its
 *  HTML, by its `:name:` — and the words with each `:name:` of those marked \uE000<n>\uE001 for the
 *  relay (which writes the Discord server's emoji, else the bridge's picture link). The marks are
 *  this function's own: none may come from the words. Without HTML there are no emotes (words only). */
export function emotesOf(c: Record<string, unknown>, text: string): { text: string; emotes: { name: string; mxc: string }[] } {
  const clean = text.replace(/[\uE000\uE001]/g, "");
  const html = typeof c.formatted_body === "string" ? c.formatted_body : "";
  const emotes: { name: string; mxc: string }[] = [];
  for (const img of html.match(/<img\b[^>]*\bdata-mx-emoticon\b[^>]*>/gi) ?? []) {
    const src = /\bsrc="(mxc:\/\/[^/"\s]+\/[A-Za-z0-9_-]+)"/.exec(img)?.[1];
    const name = /\b(?:title|alt)=":([A-Za-z0-9_]{1,32}):"/.exec(img)?.[1];
    if (src && name && !emotes.some((e) => e.name === name) && emotes.length < 50) emotes.push({ name, mxc: src });
  }
  if (!emotes.length) return { text: clean, emotes };
  const at = new Map(emotes.map((e, i) => [e.name, i]));
  return { text: clean.replace(/:([A-Za-z0-9_]{1,32}):/g, (m, name: string) => (at.has(name) ? `\uE000${at.get(name)}\uE001` : m)), emotes };
}

/** A real Unicode emoji (a reaction's key, task 78): pictographs, flags and their joiners only — at
 *  least one pictograph or flag, or a keycap (1️⃣ #️⃣) — never letters, digits alone or markup (a
 *  free-text reaction is none). */
export function isUnicodeEmoji(s: string): boolean {
  if (/^[0-9#*]\ufe0f?\u20e3$/.test(s)) return true;
  return [...s].length <= 10 && !/[A-Za-z<>&]/.test(s)
    && /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3)+$/u.test(s)
    && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s);
}

/** A site reply to a comment, on Discord (task 78): a webhook cannot make a real Discord reply, so the
 *  bridge's quote line (m2d event-to-message.js:767-835) goes on top — the link to the message replied to. */
export function replyLine(guildId: string, threadId: string, messageId: string): string {
  return `-# > https://discord.com/channels/${guildId}/${threadId}/${messageId}\n`;
}

/** The name a webhook message carries: Discord refuses "discord" and "clyde" anywhere in it,
 *  "everyone" and "here" as the whole name, and anything over 80 characters. */
export function webhookName(name: string | null | undefined, fallback = "Site member"): string {
  const n = (name ?? "").replace(/discord/gi, "Disc0rd").replace(/clyde/gi, "Clyd3").replace(/[\r\n\t]/g, " ").trim().slice(0, 80);
  return !n || /^(everyone|here)$/i.test(n) ? fallback : n;
}

const NO_MENTIONS = { "m.mentions": {} };
const attachLine = (n: number) => (n > 0 ? `\n\n(${n === 1 ? "an attachment" : `${n} attachments`} on Discord)` : "");

/** A Discord post as a site forum post. Mapped tags only; an unmapped Discord tag is left off. */
export function sitePost(p: { title: string; content: string; tags: string[]; attachments: number }, tagMap: TagPair[]): Record<string, unknown> {
  const byId = new Map(tagMap.map((t) => [t.discordTagId, t.tag]));
  const tags = [...new Set(p.tags.map((id) => byId.get(id)).filter((x): x is string => !!x))].slice(0, 8);
  const title = (p.title.trim() || "Untitled post").slice(0, 160);
  const desc = `${p.content.trim()}${attachLine(p.attachments)}`.trim();
  const tagLine = tags.length ? `\n\n${tags.map((t) => `#${t}`).join(" ")}` : "";
  return {
    msgtype: "m.text",
    body: [title, desc].filter(Boolean).join("\n\n") + tagLine,
    [FORUM_TITLE_KEY]: title,
    [FORUM_TAGS_KEY]: tags,
    ...(desc ? { [FORUM_BODY_KEY]: desc } : {}),
    ...NO_MENTIONS,
  };
}

/** A Discord comment as a reply in the post's thread. */
export function siteComment(p: { content: string; attachments: number }, rootEventId: string, how: { replyTo?: string; carried?: number } = {}): Record<string, unknown> {
  const words = `${p.content.trim()}${attachLine(p.attachments)}`.trim();
  // A message whose only part is its files (task 78): the relay names it by its first file.
  const body = words || (how.carried ? "" : "…");
  return {
    msgtype: "m.text", body, ...NO_MENTIONS,
    // A Discord reply to a comment (task 78): a real reply to that comment, inside the post's thread.
    "m.relates_to": how.replyTo
      ? { rel_type: "m.thread", event_id: rootEventId, is_falling_back: false, "m.in_reply_to": { event_id: how.replyTo } }
      : { rel_type: "m.thread", event_id: rootEventId, is_falling_back: true, "m.in_reply_to": { event_id: rootEventId } },
  };
}

/** An edit of an event the mirror wrote: the new content whole, as Matrix edits are. */
export function siteEdit(target: string, newContent: Record<string, unknown>): Record<string, unknown> {
  const inner = { ...newContent };
  delete inner["m.relates_to"];
  return {
    msgtype: "m.text",
    body: `* ${typeof inner.body === "string" ? inner.body : ""}`,
    ...NO_MENTIONS,
    "m.new_content": inner,
    "m.relates_to": { rel_type: "m.replace", event_id: target },
  };
}

// The readings the word filter judges (filterReadings): the raw text; discordVisible, the best
// guess of what Discord shows; and two that delete markdown syntax outright, so that wherever the
// reader's guess and Discord could differ (an address it calls "not a link", one too long to read)
// the joined words are still judged. Each reading is ONE pass over the text.

/** The deepest a link may sit inside other links' words (or brackets be open at once) and still be
 *  read: deeper is not ordinary text → a stop. */
const LINK_DEPTH_MAX = 16;
/** The longest address (and title) between a link's parentheses the best-guess reader follows (it
 *  keeps that reading linear); a longer one is "not a link" THERE — the deleting readings judge it. */
const HREF_MAX = 2048;

/** Brackets nested too deep to read: the post is stopped (fail closed). */
export type DiscordStop = { stop: "deep" };

/** Text as Discord (and the site's own markdown) SHOWS it: a link's words without its address, an
 *  escaped mark as the mark, emphasis/spoiler/code marks gone — so `bad\word` and `b[a](…)dword`
 *  read as the one word a person sees. For the word filter only; never what is sent.
 *  → the text · the depth stop (the mirror stops the post: fail closed).
 *  @test-only exported so the best-guess reading (b) is pinned on its own; filterReadings is its caller */
export function discordVisible(t: string): string | DiscordStop {
  // A link shows its words only. Discord's markdown is simple-markdown's (discord-markdown): its
  // link rule is `[words](href "title")`, `href` maybe <wrapped>, holding one level of (brackets)
  // and escapes, spaces and a quoted title after it. ONE linear pass with a stack of open brackets
  // (never a global replace repeated over the whole text): at a `]` followed by a link's `(href)`,
  // everything since its `[` — inner links already reduced to their words — becomes those words,
  // brackets dropped; any other `]` stays as written. Each address is read at most HREF_MAX ahead,
  // so the whole pass is linear in the text (times HREF_MAX at worst).
  const out: string[] = [];
  const open: number[] = [];
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === "\\" && i + 1 < t.length) { out.push(c, t[i + 1]!); i++; continue; }
    if (c === "[") {
      if (open.length >= LINK_DEPTH_MAX) return { stop: "deep" };
      open.push(out.length);
      out.push(c);
      continue;
    }
    if (c === "]" && open.length) {
      const start = open.pop()!;
      const end = t[i + 1] === "(" ? hrefEnd(t, i + 1) : NOT_A_LINK;
      // NOT_A_LINK and TOO_LONG are not verdicts: the deleting readings carry those.
      if (end > 0) {
        const words = out.splice(start).slice(1).filter((x) => x !== "[" && x !== "]");
        for (const w of words) out.push(w);
        i = end - 1;
        continue;
      }
    }
    out.push(c);
  }
  return out.join("")
    .replace(/\\(.)/g, "$1")
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    .replace(/\|\||~~|\*\*|__|\*|`/g, "");
}

const NOT_A_LINK = -1;
const TOO_LONG = -2;
/** The end (the index after its `)`) of a link's `(href "title")` starting at `t[i] === "("`;
 *  NOT_A_LINK when it cannot close (a second `(`, a space in the address with no title, the text
 *  ends); TOO_LONG when it is still open after HREF_MAX characters and the text goes on. */
function hrefEnd(t: string, i: number): number {
  // The closing `)` may sit at most HREF_MAX characters after the `(`.
  const max = i + 1 + HREF_MAX + 1;
  const end = Math.min(t.length, max);
  const ranOut = (k: number) => k >= max && t.length > max;
  const space = (k: number) => k < end && /\s/.test(t[k]!);
  let j = i + 1;
  while (space(j)) j++;
  const wrapped = t[j] === "<";
  if (wrapped) j++;
  let paren = false;
  for (; j < end; j++) {
    const c = t[j]!;
    if (c === "\\") { j++; continue; }
    if (wrapped && c === ">") { j++; break; }
    if (c === "(") { if (paren) return NOT_A_LINK; paren = true; continue; }
    if (c === ")") { if (paren) { paren = false; continue; } return j + 1; }
    if (/\s/.test(c)) break;
  }
  if (ranOut(j)) return TOO_LONG;
  while (space(j)) j++;
  if (ranOut(j)) return TOO_LONG;
  if (t[j] === '"' || t[j] === "'") {
    let k = j + 1;
    while (k < end && t[k] !== t[j]) k++;
    if (k >= end) return t.length > max ? TOO_LONG : NOT_A_LINK;
    j = k + 1;
    while (space(j)) j++;
    if (ranOut(j)) return TOO_LONG;
  }
  return j < end && t[j] === ")" ? j + 1 : NOT_A_LINK;
}

const MARKS = /\|\||~~|\*\*|__|\*|`/g;

/** Every reading the word filter judges for one text (any one tripping it stops the post), or the
 *  depth stop. (a) the text; (b) discordVisible's best guess; (c) "syntax removed, words kept":
 *  every `[`, `]` and `\` deleted, and each parenthesised span right after a `]` deleted — to its
 *  matching `)` (nesting counted, escapes skipped), to the last `)` on the line, and to the nearest
 *  `)` — or, when a quoted title follows the address, the first `)` past it; (d) every `[ ] ( )` and `\`
 *  deleted. Each also with emphasis/spoiler/code marks removed. All linear: each reading is one
 *  pass, over arrays of "next ... at or after i" computed in one backward pass. */
export function filterReadings(t: string): string[] | DiscordStop {
  const best = discordVisible(t);
  if (typeof best !== "string") return best;
  const n = t.length;
  const nextClose = new Int32Array(n + 1).fill(-1), lastCloseOnLine = new Int32Array(n + 1).fill(-1);
  const nextSpace = new Int32Array(n + 1).fill(n), nextNonSpace = new Int32Array(n + 1).fill(n);
  const nextDq = new Int32Array(n + 1).fill(-1), nextSq = new Int32Array(n + 1).fill(-1);
  for (let i = n - 1; i >= 0; i--) {
    const c = t[i]!;
    nextClose[i] = c === ")" ? i : nextClose[i + 1]!;
    lastCloseOnLine[i] = c === "\n" ? -1 : lastCloseOnLine[i + 1]! >= 0 ? lastCloseOnLine[i + 1]! : c === ")" ? i : -1;
    const sp = /\s/.test(c);
    nextSpace[i] = sp ? i : nextSpace[i + 1]!;
    nextNonSpace[i] = sp ? nextNonSpace[i + 1]! : i;
    nextDq[i] = c === '"' ? i : nextDq[i + 1]!;
    nextSq[i] = c === "'" ? i : nextSq[i + 1]!;
  }
  // The `)` that balances each `(` (nested pairs counted), from one stack pass; -1 if none.
  const match = new Int32Array(n + 1).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    if (t[i] === "\\") { i++; continue; } // an escaped character is no parenthesis
    if (t[i] === "(") stack.push(i);
    else if (t[i] === ")" && stack.length) match[stack.pop()!] = i;
  }
  // (c): where a `](` span ends, by each of the three readings of it (-1: it does not close).
  const ends: ((open: number) => number)[] = [
    (o) => match[o]!,
    (o) => lastCloseOnLine[o + 1]!,
    (o) => {
      const afterHref = nextNonSpace[nextSpace[o + 1]!]!;
      const q = t[afterHref];
      if (q !== '"' && q !== "'") return nextClose[o + 1]!;
      const close = (q === '"' ? nextDq : nextSq)[afterHref + 1]!;
      return close < 0 ? -1 : nextClose[close + 1]!;
    },
  ];
  const deleting = ends.map((end) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const c = t[i]!;
      if (c === "]" && t[i + 1] === "(") {
        const e = end(i + 1);
        if (e >= 0) { i = e; continue; }
        continue;
      }
      if (c === "[" || c === "]" || c === "\\") continue;
      out.push(c);
    }
    return out.join("");
  });
  const bare = t.replace(/[[\]()\\]/g, "");
  const all = [t, best, ...deleting, bare];
  return [...new Set([...all, ...all.map((x) => x.replace(MARKS, ""))])];
}

/** The text the word filter reads for a Discord post or comment. */
export const filterText = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join("\n");
