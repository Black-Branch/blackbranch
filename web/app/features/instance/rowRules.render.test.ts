// The panels redesign's seven row rules (task 88, k approved 2026-11-11), mounted in the ONE row
// every Admin Panel setting uses (KeyCards' KeyRow) and the card around it:
//  1. one line for a switch, a choice or a number; text to type or paste: the name above a box sized to it
//  2. help shows while a box is empty, else behind "?" (a button, opens on press) with everything Details held
//  3. one Save per card, always there, disabled until a change; switches apply at once, above the boxes
//  4. locked settings: a name-and-value list with one line on where they are changed
//  5. state as a small label with a word
//  6. the switch first, the setup steps second; steps open until the check passes
//  7. a switch named for what On does — the stored value is not changed by the new name
// Plus what must not break: every row keeps its address (data-key), secrets never come back and no
// password manager fills them.
// Element assertions compare with === (a failed assert.equal on a jsdom element inspects the whole DOM).
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/rowRules.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: KeyCards } = await import("./KeyCards.tsx");
const { findMarkTarget } = await import("./adminMark.ts");
const { createRoot } = await import("react-dom/client");

type Pkg = "web" | "stream-api" | "stream-ingest";
const pkg = (p: Pkg, display: unknown, source = "database") => ({ package: p, known: true, source, envName: null, display, error: null, envOverrides: false });
const key = (over: Record<string, unknown>) => ({
  key: "x", label: "X", description: "", tier: "instance", kind: "string", secret: false, reload: "live", module: "core",
  defaultValue: null, testable: false, envNames: [], hostApplied: false, stored: null, tests: [], disagree: false,
  packages: [pkg("web", null)], ...over,
});
const SAVED = { updatedBy: "@casey:site.test", updatedAt: "2026-10-18T09:00:00Z" };

const KEYS = [
  key({ key: "streamer.displayName", label: "Streamer name", description: "The streamer's name as shown above the player. Also the stream title fallback.", packages: [pkg("web", "Casey")] }),
  key({ key: "site.tagline", label: "Share card line", description: "The line under the site name on a shared link." }),
  key({ key: "chat.autoPin.votes", label: "Upvotes to pin", kind: "number", defaultValue: 3, description: "How many more upvotes than downvotes.", packages: [pkg("web", 3)] }),
  key({ key: "chat.autoPin.off", label: "Turn off auto-pin", kind: "bool", description: "On = upvotes never pin a message by themselves.", packages: [pkg("web", false)] }),
  key({ key: "auth.federatedSignin", label: "Sign-in from other Matrix servers", kind: "enum", values: ["off", "on", "allowlist"], description: "Whether people may sign in here.", packages: [pkg("web", "off")] }),
  key({ key: "stripe.secretKey", label: "Stripe secret key", kind: "secret", secret: true, tier: "secret", testable: true, description: "From the Stripe dashboard.",
    stored: { display: "…abcd", ...SAVED }, packages: [pkg("web", "…abcd")] }),
  key({ key: "site.name", label: "Site name", tier: "install", envNames: ["SITE_NAME"], description: "What a viewer reads as the name of this site.", packages: [pkg("web", "Test Site", "env")] }),
  key({ key: "site.shortName", label: "Short name", tier: "install", envNames: ["SITE_SHORT_NAME"], description: "The name under the app icon.", packages: [pkg("web", null, "unset")] }),
];
const CARD = { id: "card-a", section: "site", sub: "general", title: "Card A", blurb: "What this card is for, in a sentence.", keys: KEYS.map((k) => k.key) };
const SWITCHES = { id: "card-b", section: "site", sub: "general", title: "Card B", keys: ["chat.autoPin.off"] };
const view = (keys: readonly unknown[] = KEYS, over: Record<string, unknown> = {}) => ({ processes: [], keys, botName: null, botSpeakOn: null, canRestart: true, bundle: true, render: null, ...over });

let sent: { url: string; method: string; body: unknown }[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  sent.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function mount(props: Record<string, unknown> = {}) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(React.createElement(KeyCards as never, { view: view(), groups: [CARD], onChanged: () => {}, note: () => {}, ...props }));
  });
  return { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}
const rowOf = (el: Element, k: string) => el.querySelector(`[data-key="${k}"]`) as HTMLElement;
const shown = (e: Element | null) => !!e && !e.closest("[hidden]");
const textShown = (el: Element) => [...el.querySelectorAll("*")].filter((e) => shown(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())).map((e) => e.textContent).join(" ");
async function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof dom.window.HTMLSelectElement ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event(input instanceof dom.window.HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const click = (b: Element) => act(async () => { (b as HTMLElement).click(); });

test("rule 1: a switch, a choice and a number are one line — name, then the control; a number's box is a few characters wide", async () => {
  const { el, unmount } = await mount();
  for (const k of ["chat.autoPin.off", "auth.federatedSignin", "chat.autoPin.votes"]) {
    const row = rowOf(el, k);
    const name = row.querySelector("[data-row-name]")!;
    const control = row.querySelector("[data-row-control]")!;
    assert.ok(name && control, `${k}: a name and a control`);
    assert.ok(name.parentElement === control.parentElement && name.parentElement!.hasAttribute("data-row-line"), `${k}: on one line (one line container)`);
  }
  const num = rowOf(el, "chat.autoPin.votes").querySelector("input")!;
  assert.match(num.className, /w-\[10ch\]/, "a number box is sized to a number, not the row");
  await unmount();
});

test("rule 1: text to type or paste has its name above a box sized to it; the name is the box's label", async () => {
  const { el, unmount } = await mount();
  const row = rowOf(el, "streamer.displayName");
  const name = row.querySelector("[data-row-name]")!;
  const control = row.querySelector("[data-row-control]")!;
  assert.ok(!name.closest("[data-row-line]") && !!(name.compareDocumentPosition(control) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING), "the name sits above the box, not beside it");
  const box = control.querySelector("input")!;
  assert.equal(row.querySelector(`label[for="${box.id}"]`)?.textContent, "Streamer name");
  assert.match(box.className, /max-w-\[32ch\]/, "a name's box is about a third of a line");
  assert.match(rowOf(el, "stripe.secretKey").querySelector("input")!.className, /max-w-\[52ch\]/, "a key's box is wider");
  await unmount();
});

// Re-pinned by task 101 (k, 2026-11-20: no explainer text in the product): rule 2 used to show a box's
// help while empty and keep it behind "?" once filled. Now there is no help and no "?" at all.
test("rule 2: a row is its name and its control — no hint, no '?', no Details, empty or filled", async () => {
  const { el, unmount } = await mount();
  assert.doesNotMatch(textShown(rowOf(el, "site.tagline")), /The line under the site name/, "an empty box shows no sentence");
  const row = rowOf(el, "streamer.displayName");
  assert.doesNotMatch(row.textContent ?? "", /shown above the player|Also the stream title fallback/, "a filled one hides none either");
  assert.ok(row.querySelector("details") === null);
  assert.equal(el.querySelectorAll("button[data-help-button], [data-row-help], [data-row-hint]").length, 0, "no '?' anywhere");
  assert.doesNotMatch(el.textContent ?? "", /more upvotes than downvotes/);
  await unmount();
});

test("rule 3: one Save per card, always there, disabled until a change; it saves every changed box", async () => {
  const { el, unmount } = await mount();
  const card = el.querySelector('[data-card="card-a"]')!;
  const saves = [...card.querySelectorAll("button")].filter((b) => b.textContent === "Save");
  assert.equal(saves.length, 1, "one Save for the card");
  const save = saves[0] as HTMLButtonElement;
  assert.equal(save.disabled, true, "nothing changed: disabled, but there");
  assert.match(card.querySelector("[data-card-save]")!.textContent!, /No changes/);
  await type(rowOf(el, "streamer.displayName").querySelector("input")!, "Casey Two");
  await type(rowOf(el, "chat.autoPin.votes").querySelector("input")!, "5");
  assert.equal(save.disabled, false);
  assert.match(card.querySelector("[data-card-save]")!.textContent!, /2 changes not saved/);
  sent = [];
  await act(async () => { card.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
  assert.deepEqual(sent.map((s) => [s.url, s.body]), [
    ["/api/admin/instance/streamer.displayName", { value: "Casey Two" }],
    ["/api/admin/instance/chat.autoPin.votes", { value: "5" }],
  ], "each changed box, in the card's order; nothing unchanged");
  await unmount();
});

test("rule 3: switches apply at once and sit above the boxes; a card of switches alone has no Save", async () => {
  const { el, unmount } = await mount({ groups: [CARD, SWITCHES], view: view(KEYS) });
  const card = el.querySelector('[data-card="card-a"]')!;
  const rows = [...card.querySelectorAll("[data-key]")].map((r) => r.getAttribute("data-key"));
  assert.ok(rows.indexOf("chat.autoPin.off") < rows.indexOf("streamer.displayName"), `the switch first: ${rows.join(", ")}`);
  sent = [];
  await click(rowOf(card, "chat.autoPin.off").querySelector('[role="switch"]')!);
  assert.equal(sent.length, 1, "a flip saves at once");
  const b = el.querySelector('[data-card="card-b"]')!;
  assert.equal([...b.querySelectorAll("button")].filter((x) => x.textContent === "Save").length, 0);
  await unmount();
});

// Re-pinned by task 101: no line on where they are changed; each value wears the lock mark.
test("rule 4: locked settings are a name-and-value list, each with the lock mark — no box, no line, each still addressable", async () => {
  const { el, unmount } = await mount();
  const list = el.querySelector("[data-locked-list]")!;
  assert.ok(list, "a locked list");
  assert.ok(list.querySelector("[data-locked-where]") === null, "no line on where they are changed");
  assert.doesNotMatch(list.textContent ?? "", /server/i);
  for (const k of ["site.name", "site.shortName"]) {
    const item = rowOf(el, k);
    assert.ok(list.contains(item), `${k} is in the list`);
    assert.ok(item.querySelector("input, select, textarea") === null, `${k}: never an editable-looking box`);
  }
  assert.equal(rowOf(el, "site.name").querySelector("[data-locked-value]")!.textContent, "Test Site");
  assert.equal(rowOf(el, "site.shortName").querySelector("[data-locked-value]")!.textContent, "Not set");
  for (const k of ["site.name", "site.shortName"]) assert.ok(rowOf(el, k).querySelector("[data-locked-mark]"), `${k}: the lock mark`);
  // The list comes after the rows that can be changed, and after the card's Save.
  const card = el.querySelector('[data-card="card-a"]')!;
  const all = [...card.querySelectorAll("[data-key], [data-card-save]")];
  assert.ok(all.indexOf(card.querySelector("[data-card-save]")!) < all.indexOf(rowOf(el, "site.name")));
  await unmount();
});

test("rule 5: state is a small label with a word, not a yellow sentence (waiting for a restart, applying)", async () => {
  const keys = [
    key({ key: "platform.twitch.channel", label: "Twitch channel", reload: "restart", stored: { display: "newchan", ...SAVED }, packages: [pkg("web", "newchan"), pkg("stream-ingest", "oldchan")] }),
    key({ key: "matrix.federation", label: "Federation", kind: "bool", reload: "restart", hostApplied: true, stored: { display: true, ...SAVED }, packages: [pkg("web", true)] }),
  ];
  const { el, unmount } = await mount({ view: view(keys), groups: [{ id: "c", section: "site", sub: "general", title: "C", keys: keys.map((k) => k.key) }] });
  const tw = rowOf(el, "platform.twitch.channel");
  assert.match(tw.querySelector("[data-state-label]")?.textContent ?? "", /^Waiting for a restart$/);
  assert.doesNotMatch(textShown(tw), /see the note at the top/, "no sentence per row: the card's banner says it once");
  const fed = rowOf(el, "matrix.federation");
  assert.match(fed.querySelector("[data-state-label]")?.textContent ?? "", /^Applying…$/);
  await unmount();
});

test("rule 6: the switch first, the setup steps second (open until the check passes), then the boxes", async () => {
  const stripe = [
    key({ key: "modules.stripe", label: "Card payments", kind: "bool", packages: [pkg("web", false)] }),
    key({ key: "stripe.secretKey", label: "Stripe secret key", kind: "secret", secret: true, tier: "secret", testable: true }),
  ];
  const guide = (ok: boolean | null) => ({ list: "module:stripe", on: false, page: { id: "stripe", label: "Stripe", description: "Card payments through Stripe.", docs: "", steps: [
    { id: "keys", title: "Copy the keys", need: "required", explain: "Copy the secret key.", links: [], paste: [], help: null, test: "stripe.secretKey", fields: [{ key: "stripe.secretKey", label: "Stripe secret key", description: "", secret: true, kind: "secret" }] },
  ] }, _ok: ok });
  const g = { id: "stripe", section: "payments", sub: "connections", title: "Stripe", keys: stripe.map((k) => k.key) };
  let m = await mount({ view: view(stripe), groups: [g], guides: [guide(null)] });
  const card = m.el.querySelector('[data-card="stripe"]')!;
  const order = [...card.querySelectorAll('[data-key], [data-guide]')].map((e) => e.getAttribute("data-key") ?? `guide:${e.getAttribute("data-guide")}`);
  assert.deepEqual(order, ["modules.stripe", "guide:module:stripe", "stripe.secretKey"]);
  // The guide is the one fold (components/chrome/Fold): its button says whether it is open.
  const steps = card.querySelector("[data-guide] button[aria-expanded]") as HTMLButtonElement;
  assert.equal(steps.getAttribute("aria-expanded"), "true", "never checked: the steps are open");
  assert.match(card.querySelector("[data-guide] [data-state-label]")?.textContent ?? "", /^Off$/, "the module's state as a word");
  await m.unmount();
  const passed = stripe.map((k) => k.key === "stripe.secretKey" ? { ...k, tests: [{ package: "web", ok: true, detail: "ok", testedAt: "2026-11-17T00:00:00Z" }] } : k);
  m = await mount({ view: view(passed), groups: [g], guides: [guide(true)] });
  assert.equal((m.el.querySelector("[data-guide] button[aria-expanded]") as HTMLButtonElement).getAttribute("aria-expanded"), "false", "the check passed: folded to one line");
  await m.unmount();
});

test("rule 7: 'Turn off auto-pin' reads 'Auto-pin', On when auto-pin works; a flip stores the SAME key and sense as before", async () => {
  const { el, unmount } = await mount({ groups: [SWITCHES] });
  const row = rowOf(el, "chat.autoPin.off");
  assert.match(row.querySelector("[data-row-name]")!.textContent!, /^Auto-pin/);
  const sw = row.querySelector('[role="switch"]')!;
  assert.equal(sw.getAttribute("aria-checked"), "true", "stored false = auto-pin on");
  assert.equal(sw.getAttribute("aria-label"), "Auto-pin");
  sent = [];
  await click(sw);
  assert.deepEqual(sent.map((s) => [s.url, s.body]), [["/api/admin/instance/chat.autoPin.off", { value: true }]], "switching Auto-pin OFF stores chat.autoPin.off = true");
  await unmount();
});

test("what must not break: a secret never comes back, no password manager fills any box, and every row is found by its address", async () => {
  const { el, unmount } = await mount();
  const secret = rowOf(el, "stripe.secretKey").querySelector("input")!;
  assert.equal(secret.type, "password");
  assert.equal(secret.value, "", "a saved secret never fills the box");
  assert.match(secret.placeholder, /…abcd/, "it shows as its last four");
  for (const i of el.querySelectorAll("input")) {
    assert.equal(i.getAttribute("autocomplete"), i.type === "password" ? "new-password" : "off", i.name);
    for (const a of ["data-1p-ignore", "data-lpignore", "data-bwignore"]) assert.ok(i.hasAttribute(a), `${i.name}: ${a}`);
  }
  for (const k of KEYS) assert.equal(findMarkTarget(el, k.key, null)?.row, true, `${k.key}: its row is found (a row, or in the locked list)`);
  await unmount();
});

// Re-pinned by task 101: the card's sentence is never drawn (no "?").
test("rule 7: a row named as its card is the card's title — said once; the card's sentence is never drawn", async () => {
  const g = { id: "auto-pin", section: "site", sub: "general", title: "Auto-pin", blurb: "A message with enough upvotes pins itself.", keys: ["chat.autoPin.off", "chat.autoPin.votes"] };
  const { el, unmount } = await mount({ groups: [g] });
  const card = el.querySelector('[data-card="auto-pin"]')!;
  const said = [...card.querySelectorAll("*")].filter((e) => shown(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim() === "Auto-pin"));
  assert.equal(said.length, 1, "the name is on the card once");
  const title = card.querySelector("h2")!;
  assert.ok(rowOf(card, "chat.autoPin.off").contains(title), "the title is the switch's own row");
  assert.ok(rowOf(card, "chat.autoPin.off").querySelector('[role="switch"]'), "with its switch on the title's line");
  assert.doesNotMatch(card.textContent ?? "", /enough upvotes pins itself/, "the card's sentence is not on the page");
  assert.equal(card.querySelectorAll("button[data-help-button]").length, 0);
  await unmount();
});

// Re-pinned by task 101: the state word once, for the card; no row says where they are set.
test("rule 7: several rows managed outside Black Branch say so once, for the card — as a state word", async () => {
  const keys = [
    key({ key: "mail.smtp.host", label: "Mail server", hostApplied: true, packages: [pkg("web", null)] }),
    key({ key: "mail.smtp.port", label: "Mail server port", kind: "number", hostApplied: true, packages: [pkg("web", null)] }),
  ];
  const { el, unmount } = await mount({ view: view(keys, { bundle: false }), groups: [{ id: "mail", section: "site", sub: "general", title: "Mail", keys: keys.map((k) => k.key) }] });
  const card = el.querySelector('[data-card="mail"]')!;
  assert.equal((textShown(card).match(/Managed outside Black Branch/g) ?? []).length, 1, "said once");
  assert.ok(card.querySelector("[data-managed-outside-card]"), "on the card");
  for (const k of keys) assert.ok(rowOf(card, k.key).querySelector("[data-managed-outside]") === null, `${k.key}: not on the row`);
  assert.doesNotMatch(card.textContent ?? "", /homeserver's own config|“\?”/);
  await unmount();
});

// Task 103 (A4): on a phone the place picker is the heading, and a title that repeated the place used
// to hide (chrome.css `[data-repeats-place]`). A switch row that IS its card's title hid with it,
// leaving a switch with no name; a card title that hid left its Copy link alone in an empty band.
// Now a card's head is one shape at every width: nothing in a key card is marked to hide.
test("a title that repeats the place: a switch row keeps its name, and a card keeps its title with its Copy link", async () => {
  const sw = key({ key: "modules.webhooks", label: "Webhooks", kind: "bool", packages: [pkg("web", false)] });
  const obs = key({ key: "modules.obs", label: "OBS control", kind: "bool", packages: [pkg("web", false)] });
  const groups = [
    { id: "webhooks-switch", section: "utility", sub: "webhooks", title: "Webhooks", keys: ["modules.webhooks"] },
    { id: "obs-switch", section: "utility", sub: "obs", title: "OBS", keys: ["modules.obs"] },
  ];
  const a = await mount({ view: view([sw]), groups: [groups[0]] });
  try {
    const row = rowOf(a.el, "modules.webhooks");
    assert.ok(row.querySelector('[role="switch"]'), "vacuity: the switch row");
    assert.equal(row.querySelector("[data-row-label]")?.textContent, "Webhooks");
    assert.equal(a.el.querySelectorAll("[data-repeats-place]").length, 0, "nothing in the card is marked to hide");
  } finally { await a.unmount(); }
  const b = await mount({ view: view([obs]), groups: [groups[1]] });
  try {
    const card = b.el.querySelector('[data-card="obs-switch"]')!;
    assert.equal(card.querySelector("h2")?.textContent, "OBS", "the card's title");
    const band = card.querySelector("h2")!.parentElement!;
    assert.ok(band.querySelector("button") !== null, "its Copy link sits in the same band");
    assert.equal(card.querySelectorAll("[data-repeats-place]").length, 0, "nothing in the card is marked to hide");
  } finally { await b.unmount(); }
});
