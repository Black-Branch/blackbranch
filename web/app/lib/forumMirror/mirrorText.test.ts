// The forum mirror's words (mirrorText.ts): a site post as Discord takes it, a Discord post as the
// site's forum writes one, and the names Discord refuses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTagMap, cutTo, discordComment, discordPost, discordVisible, emotesOf, filterReadings, isUnicodeEmoji, mediaOf, postBody, replyLine, siteComment, siteEdit, sitePost, webhookName } from "./mirrorText.ts";
import { FORUM_BODY_KEY, FORUM_TAGS_KEY, FORUM_TITLE_KEY, titleFromContent, tagsFromContent, previewFromContent } from "../matrixForum.ts";

const MAP = [{ discordTagId: "100000000000000401", tag: "idea" }];

test("a site post as the composer writes it: its title, its words without the title and #tag lines, its mapped tags", () => {
  const c = { msgtype: "m.text", body: "Cover this\n\nthe words\nmore\n\n#idea #other", [FORUM_TITLE_KEY]: "Cover this", [FORUM_TAGS_KEY]: ["idea", "other"] };
  assert.equal(postBody(c), "the words\nmore");
  assert.deepEqual(discordPost(c, MAP), { title: "Cover this", content: "the words\nmore", tags: ["100000000000000401"] });
  // The explicit body field wins, as in the forum's own reader.
  assert.equal(postBody({ ...c, [FORUM_BODY_KEY]: "explicit" }), "explicit");
  // A post from another client (no fields): the first line is the title.
  assert.deepEqual(discordPost({ msgtype: "m.text", body: "Just a line\nand words" }, []), { title: "Just a line", content: "and words", tags: [] });
  // Title only: Discord needs words, so the title is the words.
  assert.equal(discordPost({ msgtype: "m.text", body: "Only a title", [FORUM_TITLE_KEY]: "Only a title" }, []).content, "Only a title");
  // A picture post says so.
  assert.match(discordPost({ msgtype: "m.image", body: "Pic", [FORUM_TITLE_KEY]: "Pic", url: "mxc://a/b" }, []).content, /a picture: see it on the site/);
});

test("over Discord's caps: a title is cut to 100; words to 2000 at a break, with a note; under the cap nothing changes", () => {
  const long = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
  const out = discordPost({ msgtype: "m.text", body: `${"T".repeat(150)}\n\n${long}`, [FORUM_TITLE_KEY]: "T".repeat(150) }, []);
  assert.equal(out.title.length, 100);
  assert.ok(out.content.length <= 2000);
  assert.match(out.content, /word\d+\n… \(the rest is on the site\)$/, "cut after a whole word");
  assert.equal(cutTo("short", 2000), "short");
});

test("a site comment: the reply fallback quote is not part of it", () => {
  assert.equal(discordComment({ msgtype: "m.text", body: "> <@a:b> quoted\n\nmine" }), "mine");
  // Nothing that shows: nothing to send (the gate refuses it as empty; never a "…" placeholder).
  assert.equal(discordComment({ msgtype: "m.text", body: "" }), "");
  assert.equal(discordComment({ msgtype: "m.text", body: "\u{3164}\u{2800}" }), "");
  // A post body that shows nothing is no body: the title stands in, as for an empty one.
  assert.equal(discordPost({ msgtype: "m.text", body: "T", [FORUM_TITLE_KEY]: "T", [FORUM_BODY_KEY]: "\u{3164}" }, []).content, "T");
});

test("webhook names: Discord's refused words never reach it", () => {
  assert.equal(webhookName("Robin"), "Robin");
  assert.equal(webhookName("Discord Dan"), "Disc0rd Dan");
  assert.equal(webhookName("clyde"), "Clyd3");
  assert.equal(webhookName("everyone"), "Site member");
  assert.equal(webhookName(""), "Site member");
  assert.equal(webhookName("x".repeat(100)).length, 80);
});

test("a Discord post reads on the site exactly as a site-made post: title, words, tags, no pings", () => {
  const c = sitePost({ title: "From Discord", content: "the words", tags: ["100000000000000401", "100000000000000499"], attachments: 2 }, MAP);
  assert.equal(titleFromContent(c), "From Discord");
  assert.deepEqual(tagsFromContent(c), ["idea"], "an unmapped Discord tag is left off, never invented");
  assert.equal(previewFromContent(c), "the words (2 attachments on Discord)");
  assert.deepEqual(c["m.mentions"], {});
  const cm = siteComment({ content: "hi", attachments: 0 }, "$root");
  assert.deepEqual(cm["m.relates_to"], { rel_type: "m.thread", event_id: "$root", is_falling_back: true, "m.in_reply_to": { event_id: "$root" } });
  const e = siteEdit("$x", cm);
  assert.deepEqual(e["m.relates_to"], { rel_type: "m.replace", event_id: "$x" });
  assert.equal((e["m.new_content"] as Record<string, unknown>)["m.relates_to"], undefined, "the new content carries no relation of its own");
});

test("the tag mapping as stored is cleaned: bad ids, bad words and repeats are dropped", () => {
  assert.deepEqual(cleanTagMap([{ discordTagId: "1", tag: "x" }, { discordTagId: "100000000000000401", tag: "#idea" }, { discordTagId: "100000000000000401", tag: "again" },
    { discordTagId: "100000000000000402", tag: "IDEA" }, { discordTagId: "100000000000000403", tag: "has space" }, null]), [{ discordTagId: "100000000000000401", tag: "idea" }]);
  assert.deepEqual(cleanTagMap("nope"), []);
});

/** `b` + a link nested `n` deep around `a` + `dword`. */
const nested = (n: number) => `b${"[".repeat(n)}a${Array.from({ length: n }, (_, i) => `](https://x${i}.example)`).join("")}dword`;

test("discordVisible (review of 1e41a729): one linear pass — deeper than 16 is not legitimate text and answers a stop (the mirror stops it); 5,000 deep answers in milliseconds", () => {
  assert.deepEqual(discordVisible(nested(17)), { stop: "deep" });
  assert.deepEqual(discordVisible(`${"[".repeat(17)}x`), { stop: "deep" }, "seventeen open brackets at once");
  const deep = nested(5000);
  const t0 = performance.now();
  assert.deepEqual(discordVisible(deep), { stop: "deep" });
  const ms = performance.now() - t0;
  assert.ok(ms < 50, `5,000 deep took ${ms.toFixed(1)} ms`);
  // A long run of links side by side (not nested): linear too, and every one reads as its words.
  const wide = Array.from({ length: 2000 }, () => "[w](https://x.example)").join("");
  const t1 = performance.now();
  assert.equal(discordVisible(wide), "w".repeat(2000));
  assert.ok(performance.now() - t1 < 50, "2,000 links side by side");
  // Many "](" that never close: no quadratic scan.
  const open = "[a](".repeat(2000);
  const t2 = performance.now();
  discordVisible(open);
  assert.ok(performance.now() - t2 < 100, "2,000 unclosed links");
});

// ── The filter's readings (the lead, after five differentials in one parser): the filter no longer
// tries to BE Discord's parser — it stops a post when ANY plausible reading trips it. ──────────────
const TERM = "badword"; // a made-up filtered term
const tripped = (t: string) => { const r = filterReadings(t); return "stop" in r ? true : r.some((x) => x.includes(TERM)); };

/** Every form from every round, as one table: each must trip at least one reading. */
const FORMS: string[] = [
  // round 2 (R1): the link forms Discord's markdown accepts
  "b[a](https://x.test)dword", 'b[a](https://x.test "t")dword', "b[a]( https://x.test)dword", "b[a](https://x.test )dword",
  "b[a](https://x.test/(y))dword", "b[[a]](https://x.test)dword", "b[a](<https://x.test>)dword", "bad\\word", "bad**word**", "b||a||dword",
  // round 3 (A1): a link inside a link's words
  "b[[a](https://x.example)](https://y.example)dword", "b[[[a](https://x.example)](https://y.example)](https://z.example)dword",
  // round 4 (N3) and the review of 1e41a729: nested to the bound
  nested(9), nested(12), nested(16),
  // the review of aee33af3: an address of every length up to the input cap
  ...[2047, 2048, 2049, 7900].map((n) => `b[a](https://x.example/${"y".repeat(n - 18)})dword`),
  // this round: a space, a nested "(", a quote inside the parentheses — whatever Discord does with them
  "b[a](https://x.example/a b)dword", "b[a](https://x.example/((y)))dword", 'b[a](https://x.example "a)b")dword',
  "b[a](https://x.example 'q)dword", 'b[a](x "t" y)dword', "b[a](\\))dword", "b[a]((x)dword", "b[a](x))dword",
  // simple-markdown takes the shortest address that closes: `x(y` — only "to the nearest )" reads it so.
  "b[a](x(y)dword)",
];

test("readings: every form from every round trips at least one reading", () => {
  for (const f of FORMS) assert.ok(tripped(f), f.length > 120 ? `${f.slice(0, 60)}… (${f.length})` : f);
  // Vacuity: a text without the term trips nothing.
  assert.equal(tripped("b[a](https://x.test)dwarf"), false);
});

test("readings: a generated corpus — random links, nestings, spaces, quotes, parentheses and escapes around the parts of the term — trips whenever the visible parts spell it", () => {
  let seed = 66;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const addresses = ["https://x.example", "<https://x.example>", "https://x.example/(y)", 'https://x.example "t"', " https://x.example ",
    "https://x.example 't'", 'u "a)b"', "a b", "((x))", "\\)", "x\"y", `https://x.example/${"z".repeat(2100)}`];
  // Each part rendered with markup whose visible text is the part.
  const wrap = (part: string, depth: number): string => {
    const k = rnd(6);
    if (k === 0 || depth > 3 || !part) return part;
    if (k === 1 || k === 2) return `[${wrap(part, depth + 1)}](${addresses[rnd(addresses.length)]})`;
    if (k === 3) return `**${wrap(part, depth + 1)}**`;
    if (k === 4) return `||${wrap(part, depth + 1)}||`;
    // split the part and wrap each half
    const at = rnd(part.length + 1);
    return wrap(part.slice(0, at), depth + 1) + wrap(part.slice(at), depth + 1);
  };
  let n = 0;
  for (let c = 0; c < 3000; c++) {
    // Split the term into 1 to 4 visible parts.
    const cuts = [...new Set([rnd(TERM.length), rnd(TERM.length), rnd(TERM.length)])].sort((a, b) => a - b);
    const parts: string[] = [];
    let prev = 0;
    for (const x of [...cuts, TERM.length]) { parts.push(TERM.slice(prev, x)); prev = x; }
    const text = parts.map((p) => wrap(p, 0)).join("");
    n++;
    if (!tripped(text)) assert.fail(`not tripped: ${text.length > 200 ? text.slice(0, 200) + "…" : text}`);
  }
  assert.equal(n, 3000);
});

test("readings: the honest false-positive cost — ordinary text is stopped only if deleting bracket syntax spells a filtered word", () => {
  // Real sentences with brackets, links and parentheses that do NOT spell the term: they pass.
  for (const ok of [
    "I'd call it a bad (but honest) word choice.",
    "See [the bad review](https://x.example/word) — word for word it is fair.",
    "That was bad [citation needed] word of mouth, (sadly).",
  ]) assert.equal(tripped(ok), false, ok);
  // The cost: a word split by a parenthesis or a bracket is read joined, and stopped.
  assert.equal(tripped("ba(d)word"), true);
  assert.equal(tripped("bad[word]"), true);
});

test("readings: all linear — the input cap's worth of adversarial text answers in milliseconds", () => {
  for (const bad of ["[a](".repeat(2000), "[a]((x)(x)(x)(x)".repeat(500), "](".repeat(4000), `${"[".repeat(16)}${"](x".repeat(2600)}`, '](x "'.repeat(1600)]) {
    const t = performance.now();
    filterReadings(bad);
    assert.ok(performance.now() - t < 100, `${bad.slice(0, 12)}… took ${(performance.now() - t).toFixed(1)} ms`);
  }
});

// ── Task 78: what the site's composers write, read as one Discord message ─────────────────────────
test("media (task 78): a media event's file and its words — the words are the caption only when the body is not just the file name (MSC2530), as the room's composer writes it", () => {
  assert.deepEqual(mediaOf({ msgtype: "m.image", url: "mxc://s.test/a", body: "look at this", filename: "a.png", info: { mimetype: "image/png", size: 9 } }),
    { mxc: "mxc://s.test/a", name: "a.png", caption: "look at this", mimetype: "image/png", size: 9 });
  assert.deepEqual(mediaOf({ msgtype: "m.file", url: "mxc://s.test/b", body: "b.pdf", filename: "b.pdf" }), { mxc: "mxc://s.test/b", name: "b.pdf", caption: "", mimetype: null, size: null }, "a bare file: no words");
  assert.deepEqual(mediaOf({ msgtype: "m.image", url: "mxc://s.test/c", body: "c.png" }), { mxc: "mxc://s.test/c", name: "c.png", caption: "", mimetype: null, size: null }, "no filename: the body is the name");
  assert.equal(mediaOf({ msgtype: "m.text", body: "x" }), null);
  assert.equal(mediaOf({ msgtype: "m.image", url: "https://evil.test/x.png", body: "x" }), null, "only an mxc file");
  // With the files carried, no "(a picture: see it on the site)" line: the words alone.
  assert.equal(discordComment({ msgtype: "m.image", url: "mxc://s.test/a", body: "look", filename: "a.png" }, { files: true }), "look");
  assert.equal(discordComment({ msgtype: "m.image", url: "mxc://s.test/a", body: "a.png", filename: "a.png" }, { files: true }), "");
  assert.equal(discordComment({ msgtype: "m.image", url: "mxc://s.test/a", body: "look", filename: "a.png" }), "look\n\n(a picture: see it on the site)", "an older relay: the line, as today");
  const root = { msgtype: "m.image", url: "mxc://s.test/p", body: "Pic post", filename: "p.png", [FORUM_TITLE_KEY]: "Pic post", [FORUM_TAGS_KEY]: [], [FORUM_BODY_KEY]: "the words" };
  assert.equal(discordPost(root, [], { files: true }).content, "the words");
  assert.equal(discordPost(root, []).content, "the words\n\n(a picture: see it on the site)");
});

test("emotes (task 78): the site's emotes in a message (its <img data-mx-emoticon>) are marked for the relay in the words; :name: with no emote stays words; the relay's marks cannot be planted", () => {
  const c = { msgtype: "m.text", body: "hi :wave: and :nope: and :wave:\u{E000}", format: "org.matrix.custom.html",
    formatted_body: 'hi <img data-mx-emoticon src="mxc://s.test/w" alt=":wave:" title=":wave:" height="32"> and :nope: and <img data-mx-emoticon src="mxc://s.test/w" title=":wave:">' };
  assert.deepEqual(emotesOf(c, c.body), { text: "hi \u{E000}0\u{E001} and :nope: and \u{E000}0\u{E001}", emotes: [{ name: "wave", mxc: "mxc://s.test/w" }] });
  assert.deepEqual(emotesOf({ msgtype: "m.text", body: "plain :wave:" }, "plain :wave:"), { text: "plain :wave:", emotes: [] }, "no HTML: no emotes (words only, as the composer writes an emote-only message)");
  assert.deepEqual(emotesOf({ formatted_body: '<img data-mx-emoticon src="https://evil.test/x.png" title=":x:">' }, ":x:"), { text: ":x:", emotes: [] }, "only an mxc picture");
});

test("replies (task 78): a Discord reply to a comment arrives as a reply to that comment inside the post's thread; files carried leave no line and no placeholder", () => {
  assert.deepEqual(siteComment({ content: "yes", attachments: 0 }, "$root", { replyTo: "$theirs" })["m.relates_to"],
    { rel_type: "m.thread", event_id: "$root", is_falling_back: false, "m.in_reply_to": { event_id: "$theirs" } });
  assert.deepEqual(siteComment({ content: "yes", attachments: 0 }, "$root")["m.relates_to"], { rel_type: "m.thread", event_id: "$root", is_falling_back: true, "m.in_reply_to": { event_id: "$root" } }, "no reply: as today");
  assert.equal(siteComment({ content: "", attachments: 0 }, "$root", { carried: 1 }).body, "", "a picture-only message: the relay names it by its file");
  assert.equal(siteComment({ content: "", attachments: 0 }, "$root").body, "…");
  assert.equal(replyLine("100000000000000101", "100000000000000301", "100000000000000777"), "-# > https://discord.com/channels/100000000000000101/100000000000000301/100000000000000777\n");
});

test("isUnicodeEmoji (task 78): a reaction's key is carried only when it is a real emoji — pictographs, flags, keycaps and their joiners; never letters, digits alone or markup", () => {
  for (const yes of ["\u{1F44D}", "\u{1F44D}\u{1F3FD}", "\u{1F1EB}\u{1F1EE}", "\u2764\ufe0f", "\u{1F469}\u200d\u{1F4BB}", "1\ufe0f\u20e3", "#\u20e3"]) assert.equal(isUnicodeEmoji(yes), true, JSON.stringify(yes));
  for (const no of ["lol", "42", "#", "*", ":pog:", "<b>", "\u{1F44D}a", "", "\ufe0f", "\u{1F44D}".repeat(11)]) assert.equal(isUnicodeEmoji(no), false, JSON.stringify(no));
});
