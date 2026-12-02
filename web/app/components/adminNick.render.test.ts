// Admin nicknames replace the name, for admins only (ADR 0148).
//
// These MOUNT the real BadgesProvider (its /api/me read decides who is an admin) around the real
// chat row, the real Matrix pill and the real name component every other surface uses, with fetch
// answering like the server: an admin gets the list, nobody else ever asks for it. For an admin the
// nickname stands IN PLACE of the name — the line, a reply's header, an @mention, a Community pill —
// with the real name on hover. For a moderator and a viewer the HTML must be byte-identical to the
// same row when no nickname exists anywhere, and the list must never be requested. The broadcast
// source (/overlay/chat) shows none even when it is signed in as an admin, unless its URL asks.
//
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/adminNick.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { dom, React, act } from "../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../lib/testTsx.ts";
import { stripComments } from "../lib/testSource.ts";

installResizeObserverStub();
installRafStub();
for (const k of ["HTMLElement", "Node", "Element"] as const) {
  (globalThis as Record<string, unknown>)[k] ??= dom.window[k];
}
const { BadgesProvider } = await import("../lib/BadgesContext.tsx");
const { AdminNicknamesOff, NickName } = await import("../lib/adminNicknames.tsx");
const { AdminNicknameEditor } = await import("./AdminNick.tsx");
const { MatrixHtml } = await import("./MatrixHtml.tsx");
const { buildChatDirectory, withNicknameKeys } = await import("../lib/chatDirectory.ts");
const { default: ChatMessage } = await import("../features/chat/ChatMessage.tsx");
const { createRoot } = await import("react-dom/client");

type Role = "admin" | "mod" | "viewer";
type Msg = Parameters<typeof ChatMessage>[0]["msg"];

const PAT = "@pat:site.test";
const TW_CANON = "0123456789ab";
const SITE_LINE = { id: 1, platform: "native", username: "Pat", matrixId: PAT, message: "hello", ts: 1, publicId: "pub-site" } as unknown as Msg;
const TWITCH_LINE = { id: 2, platform: "twitch", username: "pat_tw", message: "hi", ts: 1, publicId: "pub-tw" } as unknown as Msg;
// Someone else's line that replies to Pat and mentions both of Pat's identities.
const REPLY_LINE = {
  id: 3, platform: "native", username: "Sam", matrixId: "@sam:site.test", publicId: "pub-sam", ts: 2,
  message: "@Pat and @pat_tw, look", reply_to_id: 1, reply_to_username: "Pat", reply_to_text: "hello",
} as unknown as Msg;
const DIRECTORY = buildChatDirectory([SITE_LINE, TWITCH_LINE, REPLY_LINE]);

let nicknameReads = 0;
let saved: unknown[] = [];
let list: Record<string, string> = { [PAT]: "Big Pat", [TW_CANON]: "Big Pat" };
function serve(role: Role) {
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url === "/api/me") return json({ isAdmin: role === "admin", isMod: role !== "viewer", matrixId: "@me:site.test" });
    if (url === "/api/admin/nicknames") {
      if (role !== "admin") return new Response("Forbidden", { status: 403 });
      if (init?.method === "POST") { saved.push(JSON.parse(String(init.body))); return json({ ok: true }); }
      nicknameReads++;
      return json({ nicknames: list });
    }
    if (url === "/api/mod/identity/resolve") {
      if (role === "viewer") return new Response("Forbidden", { status: 403 });
      return json({ ids: { "pub-tw": { canonicalId: TW_CANON, matrixId: null }, "pub-site": { canonicalId: null, matrixId: PAT }, "pub-sam": { canonicalId: null, matrixId: "@sam:site.test" } } });
    }
    return json({ catalog: [], perUser: {} });
  };
}

const settle = async (fn: () => void) => {
  await act(async () => {
    fn();
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  });
};

/** Mount `el` inside the real provider as `role`; returns the host's HTML after the reads land. */
async function render(role: Role, el: React.ReactElement): Promise<{ html: string; host: HTMLElement; unmount: () => Promise<void> }> {
  serve(role);
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await settle(() => root.render(React.createElement(BadgesProvider, null, el)));
  await settle(() => {});
  await settle(() => {});
  return { html: host.innerHTML, host, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}
async function htmlOf(role: Role, el: React.ReactElement): Promise<string> {
  const r = await render(role, el);
  await r.unmount();
  return r.html;
}

// The row as each host mounts it: site chat and /chat pass the mod controls to a moderator.
const row = (msg: Msg, role: Role) =>
  React.createElement(ChatMessage, { msg, emotes: {}, directory: DIRECTORY, ...(role === "viewer" ? {} : { onModDelete: () => {} }) });

// A Community message mentioning Pat the way every Matrix client writes it.
const PILL = [{ t: "el", tag: "a", attrs: { href: `https://matrix.to/#/${PAT}` }, children: [{ t: "text", text: "Pat" }] }, { t: "text", text: " hi" }];
const pill = () => React.createElement(MatrixHtml, { nodes: PILL as never, truncated: false, emotes: {} });

test("site chat: for an admin the nickname stands in place of the name, on a site line and a linked Twitch line", async () => {
  for (const [msg, real] of [[SITE_LINE, "Pat"], [TWITCH_LINE, "pat_tw"]] as const) {
    const r = await render("admin", row(msg, "admin"));
    const name = r.host.querySelector(".chat-un-style");
    assert.equal(name?.textContent, "Big Pat", `the ${msg.platform} line still shows the real name, not the nickname`);
    assert.ok(name?.getAttribute("title")?.includes(real), "the real name is not one hover away");
    assert.ok(!r.host.textContent?.replaceAll("Big Pat", "").includes(real),`the real name ${real} is still drawn beside the nickname`);
    assert.equal(r.host.querySelectorAll("[data-admin-nick]").length, 1, "a second name tag is still drawn");
    await r.unmount();
  }
});

test("site chat: a reply's header and an @mention show the nickname to an admin; the message text stays what was sent", async () => {
  const r = await render("admin", row(REPLY_LINE, "admin"));
  const header = [...r.host.querySelectorAll("span")].find((s) => s.textContent === "Big Pat" && s.closest(".chat-msg-body") === null);
  assert.ok(header, "the reply header still names Pat by the real name");
  const mentions = [...r.host.querySelectorAll(".chat-mention")].map((m) => m.textContent);
  assert.deepEqual(mentions, ["@Big Pat", "@Big Pat"], "a mention still shows the real name");
  assert.equal(r.host.querySelector(".chat-un-style")?.textContent, "Sam", "a person with no nickname changed");
  await r.unmount();
});

test("Community: a mention pill shows the nickname to an admin and keeps the real Matrix id on hover", async () => {
  const r = await render("admin", pill());
  const p = r.host.querySelector("span[title]");
  assert.equal(p?.textContent, "@Big Pat");
  assert.equal(p?.getAttribute("title"), PAT, "the pill lost the real id");
  await r.unmount();
});

test("a moderator and a viewer: no nickname anywhere, the list never asked for, the HTML byte-identical to a world with none", async () => {
  for (const role of ["mod", "viewer"] as const) {
    for (const [what, el] of [
      ["site line", () => row(SITE_LINE, role)], ["twitch line", () => row(TWITCH_LINE, role)],
      ["reply + mentions", () => row(REPLY_LINE, role)], ["pill", pill],
      ["name", () => React.createElement(NickName, { name: "Pat", matrixId: PAT })],
    ] as const) {
      nicknameReads = 0;
      list = { [PAT]: "Big Pat", [TW_CANON]: "Big Pat" };
      const withNick = await htmlOf(role, el());
      list = {};
      const without = await htmlOf(role, el());
      assert.equal(withNick, without, `a ${role}'s ${what} changed because a nickname exists`);
      assert.ok(!withNick.includes("Big Pat") && !withNick.includes("admin-nick"), `a ${role} saw the nickname on the ${what}`);
      assert.equal(nicknameReads, 0, `a ${role}'s page asked for the nickname list`);
      assert.ok(withNick.includes("Pat") || withNick.includes("pat_tw"), `vacuity: the ${what} rendered`);
    }
  }
  list = { [PAT]: "Big Pat", [TW_CANON]: "Big Pat" };
});

test("the broadcast overlay: none even for an admin's signed-in source; its own row is unchanged", async () => {
  const overlayRow = (msg: Msg) => React.createElement(AdminNicknamesOff, null, React.createElement(ChatMessage, { msg, emotes: {}, directory: DIRECTORY }));
  for (const msg of [SITE_LINE, REPLY_LINE]) {
    const admin = await htmlOf("admin", overlayRow(msg));
    const viewer = await htmlOf("viewer", overlayRow(msg));
    assert.ok(!admin.includes("Big Pat"), "the broadcast showed an admin's nickname");
    assert.equal(admin, viewer, "the broadcast row differs for an admin's source");
  }
  // Asked for (?nicknames=1, no switch): it replaces there too.
  const asked = await render("admin", React.createElement(ChatMessage, { msg: SITE_LINE, emotes: {} }));
  assert.equal(asked.host.querySelector(".chat-un-style")?.textContent, "Big Pat");
  await asked.unmount();
  // The OBS page wraps the overlay in the switch unless its URL asks (?nicknames=1).
  const raw = readFileSync(join(import.meta.dirname, "../overlay/chat/page.tsx"), "utf8");
  const src = stripComments(raw);
  assert.match(src, /return nicknames === "1" \? overlay : <AdminNicknamesOff>\{overlay\}<\/AdminNicknamesOff>;\s*\}\s*$/,
    "the broadcast page shows nicknames without being asked (or the read was cut short)");
});

test("the name and the editor every other surface uses: admins only", async () => {
  const el = () => React.createElement("div", null,
    React.createElement(NickName, { name: "Pat", matrixId: PAT }),
    React.createElement(AdminNicknameEditor, { ids: { matrixId: PAT } }));
  const admin = await render("admin", el());
  assert.equal(admin.host.querySelector("[data-admin-nick]")?.textContent, "Big Pat");
  assert.ok(admin.host.querySelector("[data-admin-nick]")?.getAttribute("title")?.includes("Pat"));
  const box = admin.host.querySelector("input") as HTMLInputElement | null;
  assert.equal(box?.value, "Big Pat", "the editor does not show the saved nickname");
  assert.ok(admin.host.querySelector('[aria-label="Nickname (admins only)"]'));
  // Clear sends null for the person.
  saved = [];
  const clear = [...admin.host.querySelectorAll("button")].find((b) => b.textContent === "Clear");
  assert.ok(clear, "no Clear button for a saved nickname");
  await settle(() => { clear!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  assert.deepEqual(saved, [{ matrixId: PAT, nickname: null }]);
  await admin.unmount();
  for (const role of ["mod", "viewer"] as const) {
    assert.equal(await htmlOf(role, el()), "<div>Pat</div>", `a ${role} sees the nickname or the editor`);
  }
});

test("typing @ finds a person by nickname and by real name, and writes the real name", () => {
  const people = withNicknameKeys(DIRECTORY.list, (p) => (p.matrixId === PAT ? "Big Pat" : null));
  const pat = people.find((p) => p.matrixId === PAT)!;
  assert.equal(pat.name, "Pat", "what is written into the box changed from the real name");
  for (const typed of ["big", "bigp", "pat"]) {
    assert.ok(pat.keys.some((k) => k.startsWith(typed)), `@${typed} does not find Pat`);
  }
  const sam = people.find((p) => p.name === "Sam")!;
  assert.deepEqual(sam.keys, DIRECTORY.list.find((p) => p.name === "Sam")!.keys, "a person with no nickname changed");
  assert.equal(withNicknameKeys(DIRECTORY.list, () => null), DIRECTORY.list, "no nicknames must hand back the same list");
});

test("restart and retry: a remount still shows it to an admin and never to a viewer", async () => {
  nicknameReads = 0;
  const first = await htmlOf("admin", React.createElement(NickName, { name: "Pat", matrixId: PAT }));
  const again = await htmlOf("admin", React.createElement(NickName, { name: "Pat", matrixId: PAT }));
  assert.ok(first.includes("Big Pat") && again.includes("Big Pat"));
  const v = await htmlOf("viewer", React.createElement(NickName, { name: "Pat", matrixId: PAT }));
  assert.equal(v, "Pat");
});

// Every surface that drew the old second-name tag now draws the name through the nickname, and the
// tag is gone; the cards keep the real name one line away.
test("every name surface replaces; the second-name tag is gone; the cards keep the real name", () => {
  // Vacuity: every scanned file's stripped text still ends with the raw file's last 60 characters
  // (all of them end in code), so a short read cannot make a "does not contain" pass.
  const read = (p: string) => {
    const raw = readFileSync(join(import.meta.dirname, "..", p), "utf8");
    const src = stripComments(raw);
    assert.ok(src.trimEnd().endsWith(raw.trimEnd().slice(-60)), `vacuity: ${p} was not read to its end`);
    return src;
  };
  const sites: [string, RegExp][] = [
    ["features/chat/ChatMessage.tsx", /useAdminNickname\(modIds\)/],
    // A shown Discord puppet's line takes its PERSON's nickname (ADR 0158: personIdOf).
    ["components/MatrixMessageRow.tsx", /const personId = personIdOf\(looks, senderId\);[\s\S]*useAdminNickname\(\{ matrixId: personId \}\)/],
    ["components/MatrixHtml.tsx", /useAdminNickname\(/],
    ["lib/renderText.tsx", /<NickName /],
    ["components/MemberCard.tsx", /<NickName name=\{link\?\.n \?\? memberName\(member\)\} matrixId=\{personIdOf\(looks, member\.userId\)\}/],
    ["components/UserCard.tsx", /useAdminNickname\(/],
    ["features/community/MemberList.tsx", /<NickName name=\{v\.label\}/],
    ["features/community/ChannelColumn.tsx", /<NickName name=\{face\.label\}/],
    ["features/community/Timeline.tsx", /<NickName name=\{label\}/],
    ["features/moderation/IdentitySection.tsx", /<NickName name=\{displayName\(selected\)\}/],
    ["features/moderation/sections/ChatHistorySection.tsx", /<NickName name=\{m\.username\}/],
    ["features/chat/ChatInput.tsx", /useNicknamedPeople\(mentionCandidates\)/],
  ];
  for (const [p, re] of sites) assert.match(read(p), re, `${p} does not draw the name through the nickname`);
  for (const [p] of sites) assert.doesNotMatch(read(p), /<AdminNick\b/, `${p} still draws the second-name tag`);
  assert.doesNotMatch(read("components/AdminNick.tsx"), /export function AdminNick\(/, "the tag component is still exported");
  assert.doesNotMatch(read("globals.css"), /\.admin-nick\b/, "the tag's style is still defined");
  // The cards name the real account under a nickname.
  assert.match(read("components/MemberCard.tsx"), /data-admin-nick-real/);
  assert.match(read("components/UserCard.tsx"), /data-admin-nick-real/);
});

// Where a nickname can come from: the table is named only by the admin-only server module and
// the account deletion — never by stream-api or stream-ingest, so no socket frame can carry one.
test("only the admin route's module and the deletion read the table; neither backend touches it", () => {
  const ROOT = join(import.meta.dirname, "../../..");
  const found: string[] = [];
  let scanned = 0;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(m?[jt]sx?)$/.test(name) || /\.test\./.test(name)) continue;
      scanned++;
      if (readFileSync(p, "utf8").includes("admin_nicknames")) found.push(relative(ROOT, p));
    }
  };
  for (const d of ["web/app", "web/lib", "stream-api", "stream-ingest"]) walk(join(ROOT, d));
  assert.ok(scanned > 500, "vacuity: the scan read the packages");
  assert.deepEqual(found.sort(), ["web/app/lib/accountDeletion.ts", "web/app/lib/adminNicknameServer.ts"]);
});
