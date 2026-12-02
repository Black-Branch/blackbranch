// The go-live announcement's words and the Matrix content they are posted as. Pure.
//
// The ping is exactly two things together: the text starts with "@room " and m.mentions says
// { room: true }. Matrix clients notify on m.mentions; the Discord bridge (OOYE) turns a WRITTEN
// "@room" into @everyone when the sender may notify the room. So text that must not ping — a Test, a
// post with the ping off, or an @room someone typed into a template — carries no written @room:
// quietMentions puts a word joiner after the "@", which reads the same and matches neither side.

export const PLACEHOLDERS = ["streamer", "title", "platforms", "link", "site"] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

/** Used while announce.template is unset (the schema's description quotes it; the Stream tab's card
 *  starts its editor from it). */
export const DEFAULT_TEMPLATE = "{streamer} is live: {title}\nOn {platforms}\n{link}";
const MAX_TEMPLATE = 1000;
export const MAX_TITLE = 200;
/** An admin's announcement. Discord takes 2000 characters; "@room " and the bridge's own marks fit. */
export const MAX_MANUAL = 1500;

/** What the site knows when it posts. `platforms` = the labels of the platforms live now, in order. */
export type GoLiveFacts = {
  streamer: string; title: string | null; platforms: readonly string[]; link: string; site: string;
  /** Every platform's title in the order `title` was picked from (live first): a post under an
   *  admin's own account picks from these (announceWords.ts). Absent = only `title` is known. */
  titles?: readonly { platform: string; title: string }[];
};

const SLOT = /\{([a-zA-Z]+)\}/g;
const isPlaceholder = (s: string): s is Placeholder => (PLACEHOLDERS as readonly string[]).includes(s);
const allowedWords = () => PLACEHOLDERS.map((p) => `{${p}}`).join(" ");

/** Why a template cannot be used, or null. */
export function templateProblem(template: string): string | null {
  if (template.length > MAX_TEMPLATE) return `the message is longer than ${MAX_TEMPLATE} characters`;
  for (const m of template.matchAll(SLOT)) {
    if (!isPlaceholder(m[1]!)) return `unknown placeholder {${m[1]}}; the ones that work: ${allowedWords()}`;
  }
  return null;
}

/** "Twitch", "Twitch and YouTube", "Twitch, YouTube and Kick".
 *  @test-only renderTemplate is its consumer; the test pins the words on their own. */
export function platformWords(labels: readonly string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

// Left at the end of a line when the placeholder after it was empty ("is live: " with no title).
const DANGLING = /[\s:;,·—–-]+$/u;

/** The go-live text. A line whose placeholders all came out empty is left out; a line without
 *  placeholders always stays. */
export function renderTemplate(template: string | null, facts: GoLiveFacts): string {
  // A template that cannot be used (the Doctor says why) posts the default rather than a broken line.
  const t = template && template.trim() && !templateProblem(template) ? template : DEFAULT_TEMPLATE;
  const value = (p: Placeholder): string => {
    switch (p) {
      case "streamer": return facts.streamer.trim();
      case "title": return (facts.title ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
      case "platforms": return platformWords(facts.platforms);
      case "link": return facts.link.trim();
      case "site": return facts.site.trim();
    }
  };
  const lines: string[] = [];
  for (const line of t.replace(/\r\n?/g, "\n").split("\n")) {
    const slots = [...line.matchAll(SLOT)].map((m) => m[1]!).filter(isPlaceholder);
    if (slots.length && slots.every((p) => !value(p))) continue;
    const out = line.replace(SLOT, (all, name: string) => (isPlaceholder(name) ? value(name) : all))
      .replace(/[ \t]+/g, " ").trim().replace(DANGLING, "");
    if (out) lines.push(out);
  }
  return lines.join("\n");
}

/** A written @room / @everyone / @here that pings nobody: a word joiner after the "@".
 *  @test-only announcementContent is its consumer; the test pins the quieting on its own. */
export function quietMentions(text: string): string {
  return text.replace(/@(?=(room|everyone|here)\b)/gi, "@⁠");
}

export type AnnouncementContent = { msgtype: "m.text"; body: string; "m.mentions": { room?: true } };

/** The m.room.message content. `ping` = the "@room " prefix and m.mentions.room; else neither. */
export function announcementContent(text: string, ping: boolean): AnnouncementContent {
  const quiet = quietMentions(text);
  return ping
    ? { msgtype: "m.text", body: `@room ${quiet}`, "m.mentions": { room: true } }
    : { msgtype: "m.text", body: quiet, "m.mentions": {} };
}

/** The Test button's line: clearly a test, never a ping (its row is posted with ping off). */
export function testText(site: string): string {
  return `Test: this is where ${site || "the site"} posts when the stream goes live. Nobody was pinged.`;
}
