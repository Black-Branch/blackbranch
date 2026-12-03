// The forum relay's file, emoji and reaction helpers (install/ooye/forum-media.js): a file's REAL
// type from its bytes, the one address rule for Discord's file servers, the bridge's emoji table
// shape (a bridge upgrade that changes it fails closed), and the emoji text forms OOYE writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const m = require("./ooye/forum-media.js");

const bytes = (...parts) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));

test("media: a file's type is read from its bytes, never the name or the declared type; SVG, HTML and anything unknown are refused", () => {
  assert.equal(m.sniff(bytes([0x89], "PNG\r\n\x1a\n", "rest")), "image/png");
  assert.equal(m.sniff(bytes([0xff, 0xd8, 0xff, 0xe0], "x")), "image/jpeg");
  assert.equal(m.sniff(bytes("GIF89a", "x")), "image/gif");
  assert.equal(m.sniff(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 ")), "image/webp");
  assert.equal(m.sniff(bytes([0, 0, 0, 0x18], "ftypmp42", "x")), "video/mp4");
  assert.equal(m.sniff(bytes([0x1a, 0x45, 0xdf, 0xa3], "x")), "video/webm");
  assert.equal(m.sniff(bytes("%PDF-1.7\n")), "application/pdf");
  assert.equal(m.sniff(bytes("plain words, nothing else\n")), "text/plain");
  for (const bad of [bytes("<svg xmlns=\"http://www.w3.org/2000/svg\"/>"), bytes("<!doctype html><html>"), bytes("  <script>x</script>"), bytes([0x4d, 0x5a, 0x90, 0]), bytes("text with a NUL", [0])]) {
    assert.equal(m.sniff(bad), null, bad.toString("latin1").slice(0, 20));
  }
  assert.equal(m.kindOf("image/gif"), "m.image");
  assert.equal(m.kindOf("video/webm"), "m.video");
  assert.equal(m.kindOf("application/pdf"), "m.file");
  assert.equal(m.kindOf("image/svg+xml"), null);
});

test("media: Discord files are fetched only from Discord's own file servers (and the tests' loopback stand-in)", () => {
  for (const ok of ["https://cdn.discordapp.com/attachments/1/2/a.png", "https://media.discordapp.net/attachments/1/2/a.png?ex=1"]) assert.equal(m.cdnAllowed(ok, null), true, ok);
  for (const bad of ["http://cdn.discordapp.com/a.png", "https://cdn.discordapp.com.evil.test/a.png", "https://evil.test/https://cdn.discordapp.com/", ["https://user", "cdn.discordapp.com/a"].join("@") /* credentials before the host */, "https://cdn.discordapp.com:8443/a", "file:///etc/passwd", "", null]) {
    assert.equal(m.cdnAllowed(bad, null), false, String(bad));
  }
  assert.equal(m.cdnAllowed("http://127.0.0.1:9/attachments/a.png", "http://127.0.0.1:9"), true, "the stand-in, when it is the configured CDN");
  assert.equal(m.cdnAllowed("http://127.0.0.1:9/attachments/a.png", null), false);
});

test("emoji: the bridge's emoji table is used only when its shape is exactly the one this relay knows", () => {
  const db = new DatabaseSync(":memory:");
  assert.equal(m.emojiTableOk(db), false, "no table");
  db.exec("CREATE TABLE emoji (emoji_id TEXT NOT NULL, name TEXT NOT NULL, animated INTEGER NOT NULL, mxc_url TEXT NOT NULL, PRIMARY KEY(emoji_id))");
  assert.equal(m.emojiTableOk(db), true);
  const changed = new DatabaseSync(":memory:");
  changed.exec("CREATE TABLE emoji (emoji_id TEXT NOT NULL, name TEXT NOT NULL, animated INTEGER NOT NULL, mxc_url TEXT NOT NULL, extra TEXT, PRIMARY KEY(emoji_id))");
  assert.equal(m.emojiTableOk(changed), false, "a column added by a bridge upgrade: fail closed");
});

test("emoji: the shape this relay expects is the one the bridge version the image is built from defines (a version bump turns this red until someone looks)", () => {
  const docker = readFileSync(path.join(import.meta.dirname, "ooye", "Dockerfile"), "utf8");
  assert.match(docker, /ARG OOYE_REF=v3\.8\.3\b/, "the bridge version the expected emoji table was read from");
  assert.match(docker, /ARG OOYE_COMMIT=b2b2c84a58d9a2ad3bb670c12ed2c08c797b0ef6\b/);
  // OOYE v3.8.3, src/db/orm-defs.d.ts and a migrated ooye.db's sqlite_master: emoji { emoji_id, name,
  // animated, mxc_url } (no 3.8 migration touches it).
  assert.deepEqual(m.EMOJI_COLUMNS, ["animated", "emoji_id", "mxc_url", "name"]);
});

test("emoji: a Discord custom emoji becomes OOYE's <img data-mx-emoticon> in the HTML; the words stay :name:; everything else is escaped", () => {
  const { body, html } = m.withEmoji("hi :wave: and <b>:other:</b> & :wave:", [{ name: "wave", mxc: "mxc://example.test/abc" }]);
  assert.equal(body, "hi :wave: and <b>:other:</b> & :wave:");
  assert.equal(html, 'hi <img data-mx-emoticon height="32" src="mxc://example.test/abc" title=":wave:" alt=":wave:"> and &lt;b&gt;:other:&lt;/b&gt; &amp; <img data-mx-emoticon height="32" src="mxc://example.test/abc" title=":wave:" alt=":wave:">');
  assert.equal(m.withEmoji("no emoji here", []).html, null, "no emoji: no HTML (body only, as today)");
  assert.equal(m.withEmoji(":x:", [{ name: "x", mxc: "https://evil.test/x.png" }]).html, null, "only an mxc picture");
});

test("emoji: a reaction is a real emoji or a custom one; free text is never a reaction", () => {
  for (const ok of ["👍", "❤️", "🇫🇮", "👩‍👩‍👧", "1️⃣"]) assert.equal(m.unicodeReaction(ok), true, ok);
  for (const bad of ["lol", "a👍", "", "👍".repeat(20), "<b>"]) assert.equal(m.unicodeReaction(bad), false, bad);
});

// Vacuity anchor (END of the file): the module is the one the relay loads.
test("media (M6): ISO media is video/mp4 only for the MP4 video brands — HEIC and AVIF pictures, QuickTime and .m4a audio are refused, not carried as videos that will not play", () => {
  const iso = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}`, "latin1"), Buffer.alloc(16)]);
  for (const b of ["isom", "mp42", "avc1"]) assert.equal(m.sniff(iso(b)), "video/mp4", b);
  for (const b of ["heic", "avif", "qt  ", "M4A ", "mif1"]) assert.equal(m.sniff(iso(b)), null, b);
});

test("media (M6): a text file whose 4,096-byte cut splits a character is still text; an invalid one is not", () => {
  const long = Buffer.concat([Buffer.from("a".repeat(4095)), Buffer.from("\u00e9", "utf8"), Buffer.from(" more")]);
  assert.equal(m.sniff(long), "text/plain");
  assert.equal(m.sniff(Buffer.from([0x61, 0x62, 0xff, 0x63])), null);
});

test("media (B1): the stored form and its fingerprint — the same for what was sent and what Discord gives back, whatever the order of the files; any difference in the words or a file differs", () => {
  const sent = m.storedMessage("  hi <:Wave:300000000000000002>\n", [{ name: "a.png", size: 9 }, { name: "b.png", size: 3 }]);
  assert.deepEqual(sent, { content: "hi <:Wave:300000000000000002>", attachments: [{ filename: "a.png", size: 9 }, { filename: "b.png", size: 3 }] });
  const back = { id: "1", content: "hi <:Wave:300000000000000002>", attachments: [{ filename: "b.png", size: 3, id: "9" }, { filename: "a.png", size: 9, id: "8" }] };
  assert.equal(m.fingerprint(sent), m.fingerprint(back));
  for (const other of [{ ...back, content: "hi :Wave:" }, { ...back, attachments: back.attachments.slice(1) }, { ...back, attachments: [{ filename: "b.png", size: 4 }, back.attachments[1]] }, { ...back, attachments: [{ filename: "c.png", size: 3 }, back.attachments[1]] }]) {
    assert.notEqual(m.fingerprint(sent), m.fingerprint(other));
  }
});

test("media: a reaction's Unicode emoji — keycaps yes; digits alone, letters and markup no (the site's rule too)", () => {
  for (const yes of ["\u{1F44D}", "1\ufe0f\u20e3", "\u{1F1EB}\u{1F1EE}"]) assert.equal(m.unicodeReaction(yes), true, yes);
  for (const no of ["42", "#", "lol", "<b>", ""]) assert.equal(m.unicodeReaction(no), false, no);
});

test("vacuity: forum.js loads this module", () => {
  assert.match(readFileSync(path.join(import.meta.dirname, "ooye", "forum.js"), "utf8"), /require\("\.\/forum-media\.js"\)/);
});
