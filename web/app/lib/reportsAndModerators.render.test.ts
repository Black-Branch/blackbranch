// Reports (filing one from a message; mods reading them in the Mod Panel) and appointing
// moderators (the Admin Panel's list; /mod and /unmod in the help).
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/reportsAndModerators.render.test.ts

import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "./testDom.ts";
import { installResizeObserverStub } from "./testTsx.ts";

installResizeObserverStub();
const { openReportDialog, reportOutcome } = await import("@/app/components/ReportDialog");
const { default: ReportsSection } = await import("@/app/features/moderation/sections/ReportsSection");
const { default: ModeratorList, StaffList } = await import("@/app/features/moderation/sections/ModeratorList");
const { helpText } = await import("./commands/parse.ts");
const { createRoot } = await import("react-dom/client");

// A role removal ignores a confirm within 500 ms of the press that armed it (the same gesture, not an
// answer): the tests move the clock instead of waiting.
const realNow = performance.now.bind(performance);
let skew = 0;
performance.now = () => realNow() + skew;
const later = () => { skew += 1000; };

type Call = { url: string; method: string; body: Record<string, unknown> | undefined };
function serve(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = Object.keys(routes).find((k) => String(url).startsWith(k));
    return Promise.resolve(new Response(JSON.stringify(key ? routes[key] : {}), { status: 200, headers: { "content-type": "application/json" } }));
  };
  return calls;
}
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
function button(re: RegExp): HTMLButtonElement | null {
  return ([...dom.window.document.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => re.test(b.textContent ?? "")) ?? null;
}
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}
async function mount(el: React.ReactElement) {
  resetStorage();
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  return { host, cleanup: () => act(async () => { root.unmount(); host.remove(); }) };
}

test("Report on a platform-only chatter's line sends the MESSAGE (platform + id) and a reason — no identity", async () => {
  const calls = serve({ "/api/support/report": { ok: true } });
  await act(async () => { openReportDialog({ platform: "kick", messageId: 99, name: "rowdy" }); });
  const box = dom.window.document.querySelector('textarea[aria-label="Reason"]') as HTMLTextAreaElement;
  assert.ok(box, "the dialog opened");
  await act(async () => { type(box, "slurs"); });
  await act(async () => { button(/^Send report$/)!.click(); });
  await tick();
  const sent = calls.filter((c) => c.url === "/api/support/report");
  assert.deepEqual(sent.map((c) => c.body), [{ platform: "kick", messageId: 99, reason: "slurs" }]);
  assert.match(dom.window.document.body.textContent ?? "", /Reported — the mods will see it\./);
  await act(async () => { button(/^Cancel$/)!.click(); });
  assert.equal(dom.window.document.querySelector('textarea[aria-label="Reason"]'), null, "the dialog closed");
});

test("the dialog says why a report was refused", () => {
  assert.equal(reportOutcome(400, "self"), "That's your own message.");
  assert.equal(reportOutcome(404, "message_not_found"), "That message is gone.");
  assert.equal(reportOutcome(422, "blocked"), "That reason tripped the word filter — reword it.");
});

test("mods read reports in the Mod Panel: who, by whom, why, the reported line — and resolve them", async () => {
  const calls = serve({ "/api/mod/support": { tickets: [], reports: [{
    id: 5, reason: "slurs", created_at: new Date().toISOString(), reported: "rowdy", reporter: "casey",
    reported_id: null, reported_canonical_id: "0123456789ab", message_platform: "kick", message_id: "99", message_text: "the bad line",
  }] } });
  const { host, cleanup } = await mount(React.createElement(ReportsSection, { note: () => {} }));
  await tick();
  const text = host.textContent ?? "";
  assert.match(text, /rowdy \(no site account\) reported by casey/);
  assert.match(text, /slurs/);
  assert.match(text, /“the bad line”/);
  await act(async () => { button(/^Resolve$/)!.click(); });
  await tick();
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => c.body), [{ kind: "report", id: 5 }]);
  await cleanup();
});

test("the Admin Panel's Moderators lists the role, adds by name and removes", async () => {
  const calls = serve({ "/api/mod/setmod": { moderators: [{ matrixId: "@rosalind:site.test", displayName: "Rosalind", since: null }] } });
  const { host, cleanup } = await mount(React.createElement(ModeratorList, { note: () => {} }));
  await tick();
  assert.match(host.textContent ?? "", /Rosalind/);
  await act(async () => { type(host.querySelector('input[aria-label="Who to make a moderator"]') as HTMLInputElement, "@quinn:site.test"); });
  await act(async () => { button(/^Make moderator$/)!.click(); });
  await tick();
  // Task 104: one small mark per row, named for what it does and for whom; it asks once (fix 1).
  await act(async () => { (host.querySelector('button[aria-label="Remove moderator: Rosalind"]') as HTMLButtonElement).click(); });
  later();
  await act(async () => { button(/^Confirm remove\?$/)!.click(); });
  await tick();
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => c.body), [
    { targetId: "@quinn:site.test", grant: true },
    { targetId: "@rosalind:site.test", grant: false },
  ]);
  await cleanup();
});

test("Staff list renders: who holds Staff, Give Staff by name, Remove from Staff", async () => {
  const calls = serve({ "/api/admin/staff": { staff: [{ matrixId: "@sam:site.test", displayName: "Sam", since: null }], ok: true, changed: true, requested: true } });
  const notes: string[] = [];
  const { host, cleanup } = await mount(React.createElement(StaffList, { note: (m: string) => { notes.push(m); } }));
  await tick();
  assert.equal(host.querySelector("h2")?.textContent, "Staff");
  assert.match(host.textContent ?? "", /Sam/);
  assert.doesNotMatch(host.textContent ?? "", /power level|Matrix|—/, "plain words");
  // The field and the button each have their own name (a screen reader heard "Give Staff" twice).
  const field = host.querySelector('input[aria-label="Who to give Staff"]') as HTMLInputElement;
  assert.ok(field, "the field is named for what goes in it");
  assert.notEqual(field.getAttribute("aria-label"), button(/^Give Staff$/)!.textContent);
  await act(async () => { type(field, "@quinn:site.test"); });
  await act(async () => { button(/^Give Staff$/)!.click(); });
  await tick();
  await act(async () => { (host.querySelector('button[aria-label="Remove from Staff: Sam"]') as HTMLButtonElement).click(); });
  later();
  await act(async () => { button(/^Confirm remove\?$/)!.click(); });
  await tick();
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => [c.url, c.body]), [
    ["/api/admin/staff", { targetId: "@quinn:site.test", grant: true }],
    ["/api/admin/staff", { targetId: "@sam:site.test", grant: false }],
  ]);
  assert.deepEqual(notes, ["quinn is now Staff.", "Sam is no longer Staff."]);
  await cleanup();
});

test("removing a role asks once: the first press arms 'Confirm remove?' in place and sends nothing; leaving it disarms; the second press removes (task 104 fix 1)", async () => {
  const calls = serve({ "/api/admin/admins": { admins: [{ matrixId: "@ada:site.test", displayName: "Ada", since: null }, { matrixId: "@bo:site.test", displayName: "Bo", since: null }] } });
  const { AdminList } = await import("@/app/features/moderation/sections/ModeratorList");
  const { host, cleanup } = await mount(React.createElement(AdminList, { note: () => {} }));
  await tick();
  const mark = host.querySelector('button[aria-label="Remove admin: Ada"]') as HTMLButtonElement;
  assert.ok(mark, "the row's remove mark");
  await act(async () => { mark.click(); });
  await tick();
  assert.equal(calls.filter((c) => c.method === "POST").length, 0, "one press sends nothing");
  const confirm = button(/^Confirm remove\?$/);
  assert.ok(confirm, "the confirm in place of the mark");
  assert.ok(confirm === mark, "the same button changed its face, so focus stays on it");
  assert.equal(confirm!.getAttribute("aria-label"), "Confirm remove? Remove admin: Ada", "its name starts with what it shows and says whom");
  // A held Enter keeps clicking for as long as it is held, past any time guard: a repeated keydown is refused
  // (its default, the click, never happens), a first keydown is not.
  const held = new dom.window.KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
  confirm!.dispatchEvent(held);
  assert.equal(held.defaultPrevented, true, "a repeated Enter is refused");
  const first = new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  confirm!.dispatchEvent(first);
  assert.equal(first.defaultPrevented, false, "a deliberate Enter is not");
  // A double-click, a double tap or a held Enter: the second press lands on the confirm at once. It is the
  // same gesture, not an answer, so nothing is removed.
  await act(async () => { confirm!.click(); });
  await tick();
  assert.equal(calls.filter((c) => c.method === "POST").length, 0, "a press right after arming sends nothing");
  assert.ok(button(/^Confirm remove\?$/), "and it is still asking");
  assert.ok(host.querySelector('button[aria-label="Remove admin: Bo"]'), "only the pressed row arms");
  // Leaving the confirm disarms it.
  await act(async () => { confirm!.dispatchEvent(new dom.window.FocusEvent("blur", { bubbles: false })); confirm!.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })); });
  await tick();
  assert.ok(button(/^Confirm remove\?$/) === null, "blur disarms");
  await act(async () => { (host.querySelector('button[aria-label="Remove admin: Ada"]') as HTMLButtonElement).click(); });
  later();
  await act(async () => { button(/^Confirm remove\?$/)!.click(); });
  await tick();
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => [c.url, c.body]), [["/api/admin/admins", { targetId: "@ada:site.test", grant: false }]]);
  await cleanup();
});

test("a role row: the name on its line, the id on its own line cut with an ellipsis (still in the row's text)", async () => {
  serve({ "/api/mod/setmod": { moderators: [{ matrixId: "@a-very-long-name-here:a-long-server.example", displayName: "Long", since: null }] } });
  const { host, cleanup } = await mount(React.createElement(ModeratorList, { note: () => {} }));
  await tick();
  const id = host.querySelector("[data-role-id]") as HTMLElement;
  assert.ok(id, "the id has its own element");
  assert.equal(id.textContent, "@a-very-long-name-here:a-long-server.example");
  assert.match(id.className, /\btruncate\b/);
  assert.equal(host.querySelector("[data-role-name]")?.textContent, "Long");
  await cleanup();
});

test("/help shows /mod and /unmod to admins only, and there is no /setmod", () => {
  const admin = helpText("", { isMod: true, isAdmin: true });
  assert.match(admin, /^\/mod <user> — Make someone a moderator: the Mod Panel, and mod power in the community rooms$/m);
  assert.match(admin, /^\/unmod <user> — Remove someone's moderator role and their community room power$/m);
  assert.doesNotMatch(admin, /\/setmod|\/unsetmod/);
  assert.doesNotMatch(helpText("", { isMod: true, isAdmin: false }), /^\/mod /m);
  assert.match(helpText("mod", { isMod: true, isAdmin: true }), /^\/mod <user>/m);
});
