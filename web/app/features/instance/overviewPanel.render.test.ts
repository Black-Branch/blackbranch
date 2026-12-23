// Admin Panel → Overview, mounted for real against a Doctor answer: its failing and amber rows are
// listed, each opening the address its fix names (or the Doctor when it names none); with nothing
// wrong, one all-clear line and the link to the Doctor; a Doctor that cannot be reached says so.
// Below, every group's places as links, each with the state word its place holds: a module switch
// On / Off, a setup list Connected / Not set up, and no word where neither applies.
// Run: systemd-run --user --scope -p MemoryMax=3G node --test app/features/instance/overviewPanel.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: OverviewPanel } = await import("./OverviewPanel.tsx");
const { adminRail } = await import("./adminLayout.ts");
const { createRoot } = await import("react-dom/client");

type Pkg = "web" | "stream-api" | "stream-ingest";
const key = (k: string, display: unknown, kind = "string") => ({
  key: k, label: k, description: "", tier: "instance", kind, secret: false, reload: "live", module: "core",
  defaultValue: null, testable: false, envNames: [], hostApplied: false, stored: null, tests: [], disagree: false, notYet: false,
  packages: [{ package: "web" as Pkg, known: true, source: "database", envName: null, display, error: null, envOverrides: false }],
});
const page = (id: string, field: string) => ({ id, label: id, description: "", docs: "", steps: [{ id: "a", fields: [{ key: field, label: field, description: "", secret: false, kind: "string" }] }] });
const VIEW = {
  processes: [], botName: null, botSpeakOn: null, ownerPlugin: true,
  keys: [
    key("modules.obs", true, "bool"), key("modules.stripe", false, "bool"),
    key("platform.twitch.channel", "casey_streams"), key("platform.kick.slug", null),
  ],
  guides: [
    { list: "core:twitch", page: page("twitch", "platform.twitch.channel"), on: null },
    { list: "core:kick", page: page("kick", "platform.kick.slug"), on: null },
  ],
};

const row = (id: string, status: string, open?: string) => ({ id, area: "Site", title: `Check ${id}`, status, detail: "", fix: status === "ok" ? "" : `fix ${id}`, ...(open ? { open } : {}) });
let doctor: unknown = null;
let doctorFails = false;
/** The fresh check's answer (POST), held until the test lets it go. */
let posts = 0;
let postAnswer: Promise<unknown> = Promise.resolve(null);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  assert.equal(String(url), "/api/admin/doctor", "the Overview reads the Doctor's own answer and nothing else");
  if (doctorFails) return json({}, 500);
  if ((init?.method ?? "GET").toUpperCase() === "POST") { posts++; return json(await postAnswer); }
  return json(doctor);
}) as typeof fetch;

async function mount() {
  const opened: string[] = [];
  const went: string[] = [];
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  const opener = { can: (a: string) => a !== "gone-place", open: (a: string) => { opened.push(a); } };
  await act(async () => {
    root.render(React.createElement(OverviewPanel as never, { rail: adminRail(), inst: VIEW, opener, go: (id: string) => { went.push(id); } }));
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { el, opened, went, done: () => act(async () => { root.unmount(); el.remove(); }) };
}
const click = (b: Element | null) => act(async () => { assert.ok(b, "the link is there"); (b as HTMLElement).click(); });

test("a fail and a warn: both listed, failing first, each link opening the address its fix names; ok rows are not listed", async () => {
  doctor = { rows: [row("w", "warn", "backups"), row("o", "ok"), row("f", "fail", "payments-stripe"), row("n", "warn"), row("g", "warn", "gone-place")], bundle: false, hostAt: null, siteAt: null, hostNote: null };
  const { el, opened, went, done } = await mount();
  const rows = [...el.querySelectorAll("[data-overview-row]")];
  assert.deepEqual(rows.map((r) => r.getAttribute("data-overview-row")), ["f", "w", "n", "g"]);
  assert.match(rows[0]!.textContent ?? "", /Check f/);
  assert.equal(el.querySelector("[data-overview-clear]"), null, "no all-clear line");
  await click(rows[0]!.querySelector("button"));
  await click(rows[1]!.querySelector("button"));
  assert.deepEqual(opened, ["payments-stripe", "backups"]);
  // A row whose fix names no place, or one this install does not have: the Doctor.
  await click(rows[2]!.querySelector("button"));
  await click(rows[3]!.querySelector("button"));
  assert.deepEqual(went, ["doctor", "doctor"]);
  await done();
});

test("nothing wrong: the all-clear line and the link to the Doctor, no rows", async () => {
  doctor = { rows: [row("o", "ok"), row("g", "grey")], bundle: false, hostAt: null, siteAt: null, hostNote: null };
  const { el, went, done } = await mount();
  assert.equal(el.querySelectorAll("[data-overview-row]").length, 0);
  const clear = el.querySelector("[data-overview-clear]");
  assert.match(clear?.textContent ?? "", /Nothing needs attention/);
  await click(clear!.querySelector("[data-overview-doctor]"));
  assert.deepEqual(went, ["doctor"]);
  await done();
});

test("a bundle with no box facts yet: the Overview asks for the one fresh check, says nothing is fine before it lands, then lists what it found", async () => {
  doctor = { rows: [row("box.disk", "grey")], bundle: true, hostAt: null, siteAt: null, hostNote: null };
  let release!: (v: unknown) => void;
  postAnswer = new Promise((r) => { release = r; });
  posts = 0;
  const { el, done } = await mount();
  try {
    assert.equal(posts, 1, "one fresh check, as the Doctor page asks");
    assert.equal(el.querySelector("[data-overview-clear]"), null, "no all-clear while the box is unchecked");
    assert.equal(el.querySelectorAll("[data-overview-row]").length, 0);
    await act(async () => {
      release({ rows: [row("box.disk", "fail", "backups")], bundle: true, hostAt: new Date().toISOString(), siteAt: null, hostNote: null });
      await new Promise((r) => setTimeout(r, 0));
    });
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.deepEqual([...el.querySelectorAll("[data-overview-row]")].map((r) => r.getAttribute("data-overview-row")), ["box.disk"]);
    assert.equal(el.querySelector("[data-overview-clear]"), null);
    assert.equal(posts, 1, "still one");
  } finally { await done(); postAnswer = Promise.resolve(null); }
});

test("a Doctor that cannot be reached: a line and the link to the Doctor", async () => {
  doctorFails = true;
  try {
    const { el, done } = await mount();
    assert.ok(el.querySelector("[data-overview-doctor-failed] [data-overview-doctor]"));
    assert.equal(el.querySelector("[data-overview-clear]"), null);
    await done();
  } finally { doctorFails = false; }
});

test("every group but the Overview, in rail order, each place a link; state words: a module on, one off, a list connected, one not, none elsewhere", async () => {
  doctor = { rows: [], bundle: false, hostAt: null, siteAt: null, hostNote: null };
  const { el, went, done } = await mount();
  const rail = adminRail();
  const groups = [...new Set(rail.filter((x) => x.section !== "overview").map((x) => x.section))];
  assert.deepEqual([...el.querySelectorAll("[data-overview-group]")].map((g) => g.getAttribute("data-overview-group")), groups);
  assert.equal(el.querySelectorAll("[data-overview-place]").length, rail.length - 1, "every place but the Overview");
  const state = (id: string) => el.querySelector(`[data-overview-place="${id}"]`)?.getAttribute("data-state") ?? null;
  assert.equal(state("obs"), "On");
  assert.equal(state("payments-stripe"), "Off");
  assert.equal(state("twitch"), "Connected");
  assert.equal(state("kick"), "Not set up");
  // The view holds no PayPal switch and no Streamplace list here: no word rather than a guess.
  assert.equal(state("payments-paypal"), null);
  assert.equal(state("streamplace"), null);
  assert.equal(state("name-and-look"), null);
  assert.equal(state("doctor"), null);
  await click(el.querySelector('[data-overview-place="kick"]'));
  assert.deepEqual(went, ["kick"]);
  await done();
});
