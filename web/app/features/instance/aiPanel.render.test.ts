// Admin Panel → AI, mounted page by page: Simple shows one model for everything and keeps the
// per-service table, Detect and the tuning numbers out of sight; Advanced and the Advanced folds
// hold them. The sentences are the short ones the panel review agreed.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/aiPanel.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: AiPanel } = await import("./AiPanel.tsx");
const { buildAiView } = await import("../../lib/aiAdminView.ts");
const { buildInstanceView } = await import("../../lib/instanceAdminView.ts");
const { createRoot } = await import("react-dom/client");

type View = ReturnType<typeof buildAiView>;
const route = { enabled: true, connection: "anthropic", model: "model-a", source: "db" } as never;
function aiView(over: Partial<View> = {}): View {
  const v = buildAiView(null, null);
  return {
    ...v,
    routesReachable: true,
    slots: [
      { id: "bot.reply", kind: "chat", group: "product", owner: "product", label: "Chat bot replies", description: "Answers mentions.", needs: [],
        running: true, lockedBy: null, routes: [{ package: "stream-ingest", route, health: null }], envPinned: null, task: { enabled: true }, usage: null },
      { id: "automod.classify", kind: "chat", group: "product", owner: "product", label: "Automod check", description: "Checks messages.", needs: [],
        running: true, lockedBy: null, routes: [{ package: "stream-api", route, health: null }], envPinned: null, task: { enabled: true }, usage: null },
      { id: "embeddings", kind: "embed", group: "product", owner: "product", label: "Memory (embeddings)", description: "Embeds messages.", needs: [],
        running: true, lockedBy: null, routes: [{ package: "stream-ingest", route, health: null }], envPinned: null, task: null, usage: null },
      { id: "helpdesk.answer", kind: "chat", group: "product", owner: "product", label: "Help desk answers", description: "Answers questions.", needs: [],
        running: true, lockedBy: null, routes: [{ package: "stream-ingest", route, health: null }], envPinned: null, task: { enabled: true }, usage: null },
    ],
    prompts: [
      { slot: "automod.classify", task: "automod.classify", label: "Automod policy", defaultPrompt: "Be careful.", own: null, group: "product", help: null },
      { slot: "helpdesk.answer", task: "helpdesk.answer", label: "Help desk answers", defaultPrompt: "Be helpful.", own: null, group: "product", help: null },
    ],
    memory: { state: { model: "embed-1", connection: "openai", dim: 1536, since: "2026-10-01T00:00:00Z", status: "on" }, enabled: true, retentionDays: 90, rows: 1200, oldest: "2026-10-01T00:00:00Z", columnDim: 1536, nextPurge: 0 },
    bot: { speakOn: { site: true, twitch: "casey_bot" }, replies: 0, skippedUnlinked: 0, screened: 0, failed: 0, cooldown: 0 },
    ...over,
  } as View;
}

let served: View = aiView();
// Every write the page sends, as it left: the address, the method, the body.
const sent: { url: string; method: string; body: string | null; type: string | null }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (method !== "GET") {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    sent.push({ url: String(input), method, body: typeof init?.body === "string" ? init.body : null, type: headers["Content-Type"] ?? null });
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return new Response(JSON.stringify(served), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function mount(sub: string, v: View) {
  served = v;
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(React.createElement(AiPanel as never, { sub, inst: buildInstanceView(null), reloadInst: () => {}, note: () => {} }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}
const buttons = (el: Element, text: string) => [...el.querySelectorAll("button")].filter((b) => b.textContent === text);
const simple = (over: Partial<View> = {}) => aiView({ mode: { value: "simple", sources: [] }, ...over });
const advanced = (over: Partial<View> = {}) => aiView({ mode: { value: "advanced", sources: [] }, ...over });

test("Models, Simple: the mode is its choice alone; no per-service table, no Detect, no token cap; each connection's key is a state label", async () => {
  const { el, done } = await mount("models", simple());
  // Re-pinned by task 103: no line explaining Simple and Advanced (the wiki's), no pointer to the keys card.
  assert.ok(el.querySelector("[data-mode-line]") === null);
  assert.doesNotMatch(el.textContent ?? "", /one model for everything|under Built-in connection keys|Where model calls go/);
  assert.ok([...el.querySelectorAll("[data-key-summary] [data-state-label]")].every((x) => /^(Key set|No key)$/.test(x.textContent ?? "")));
  assert.ok(el.querySelectorAll("[data-connection]").length >= 2, "vacuity: the built-in connections are listed");
  assert.deepEqual(buttons(el, "Detect models"), []);
  assert.deepEqual(buttons(el, "Detect"), []);
  assert.ok((el.querySelector('[aria-label="Key, per service"]')) === null);
  assert.equal(el.querySelectorAll("[data-key-summary]").length, el.querySelectorAll("[data-connection]").length);
  await done();
});

test("Models, Advanced: the per-service table, Detect and the token cap are there", async () => {
  const { el, done } = await mount("models", advanced());
  assert.ok(el.querySelector("[data-mode-line]") === null);
  assert.ok(buttons(el, "Detect models").length >= 2);
  assert.ok(el.querySelector('[aria-label="Key, per service"]'));
  assert.ok((el.querySelector("[data-key-summary]")) === null);
  await done();
});

test("the chat service not answering is one plain sentence that says what to do", async () => {
  const { el, done } = await mount("models", simple({ routesReachable: false }));
  assert.ok(el.textContent?.includes("The chat service is not answering. Restart it from the server, then reload this page."));
  await done();
});

test("a task row in Simple says what it runs on in one line; Advanced lists it per service", async () => {
  const s = await mount("bot", simple());
  assert.ok(s.el.querySelector('[data-slot="bot.reply"] [data-runs-on]')?.textContent?.includes("anthropic · model-a"));
  assert.ok((s.el.querySelector('[aria-label="Per service"]')) === null);
  await s.done();
  const a = await mount("bot", advanced());
  assert.ok((a.el.querySelector("[data-runs-on]")) === null);
  assert.ok(a.el.querySelector('[aria-label="Per service"]'));
  await a.done();
});

// Re-pinned by task 101: the card's "?" sentence on where the bot answers is gone (no explainer text).
test("Chat Bot: no explainer sentence and no \"?\"; Bot usernames are under a closed Advanced fold", async () => {
  const { el, done } = await mount("bot", simple());
  assert.ok(el.querySelector("[data-answers-on]") === null);
  assert.equal(el.querySelectorAll("[data-help-button]").length, 0);
  const fold = el.querySelector('section[aria-label="Advanced"] details');
  assert.ok(fold, "an Advanced fold");
  assert.equal((fold as HTMLDetailsElement).open, false);
  await done();
});

test("Automod: the switch and skip supporters up top, one line each, no explanation; the five numbers under a closed Advanced fold; categories after the policy", async () => {
  const { el, done } = await mount("automod", simple());
  const card = el.querySelector('section[aria-label="Automod"]')!;
  assert.ok(card.textContent?.includes("Check chat messages") && card.textContent.includes("Skip paying supporters"));
  // Re-pinned by task 103: what Automod does is the wiki's; each number is a name and its box.
  assert.doesNotMatch(card.textContent ?? "", /Holds a risky site message|how long a site message may wait|below this a risky verdict/);
  assert.equal(card.querySelectorAll("[data-row-line]").length, 7, "two switches and five numbers, one line each");
  const fold = card.querySelector("details")!;
  assert.equal(fold.open, false, "closed");
  assert.equal(fold.querySelector("summary")?.textContent, "Advanced");
  assert.equal(fold.querySelectorAll("[data-automod-numbers] input").length, 5, "the five tuning numbers, in the fold");
  assert.equal(card.querySelectorAll("input").length, 5, "nothing else to type outside the fold");
  // Re-pinned by task 101: the prompt editor's help line under its name is gone.
  assert.ok(!el.textContent?.includes("What counts as risky, in your words."));
  // Re-pinned by the 2026-12-09 redesign: the policy prompt is in its task's fold, and the
  // categories (added to that policy) come straight after the Tasks card; no Prompts card.
  const order = [...el.querySelectorAll("section[aria-label]")].map((s) => s.getAttribute("aria-label"));
  assert.ok(!order.includes("Prompts"), order.join(", "));
  assert.ok(order.indexOf("Tasks") >= 0 && order.indexOf("Categories") === order.indexOf("Tasks") + 1, order.join(", "));
  await done();
});

// Re-pinned by task 103 fix 1: the state is a label in the card's title row (as Announcements' Room card),
// the embedder is a named row whose control is its picker and Turn on, and nothing sits in a box of its own.
test("Embeddings: memory's state is a label in the title row; the embedder is a named row; no box inside the card; the advanced parts are folded", async () => {
  const { el, done } = await mount("embeddings", simple());
  const card = el.querySelector('section[aria-label="Memory"]')!;
  const status = card.querySelector("[data-memory-status]")!;
  assert.equal(status.textContent, "On");
  assert.ok(status.closest(".chrome-card-name")?.querySelector("h2")?.textContent === "Memory", "the label sits beside the card's title");
  const row = (name: string) => [...card.querySelectorAll("[data-row-line]")].find((r) => r.querySelector("[data-row-label]")?.textContent === name);
  assert.equal(row("Embedder")?.querySelector("[data-row-control]")?.textContent, "openai · embed-1");
  assert.match(row("Kept")?.querySelector("[data-row-control]")?.textContent ?? "", /^1,200 messages since .+$/);
  assert.ok(row("Keep memories for"), "the retention row");
  assert.equal(card.querySelectorAll(".rounded-lg.border").length, 0, "no box inside the card");
  assert.ok((el.querySelector("dl")) === null, "no table of facts");
  const fold = card.querySelector("details") as HTMLDetailsElement;
  assert.equal(fold.open, false);
  assert.ok(buttons(fold, "Change embedder…").length === 1, "Change embedder is in the fold");
  assert.ok(fold.querySelector("[data-word-floor]"), "the word floor is in the fold");
  assert.equal(buttons(el, "Change embedder…").length, 1, "and nowhere else");
  // The Tasks card's embedding row has no switch: it says why, as a state.
  const task = el.querySelector('[data-slot="embeddings"]');
  assert.ok(task !== null, "vacuity: the embeddings task row");
  assert.ok(task!.querySelector('[role="switch"]') === null);
  assert.equal(task!.querySelector("[data-row-state] [data-state-label]")?.textContent, "Follows Memory");
  await done();
  const off = await mount("embeddings", simple({ memory: { state: null, enabled: false, retentionDays: null, rows: 0, oldest: null, columnDim: 1536, nextPurge: 0 } }));
  const offCard = off.el.querySelector('section[aria-label="Memory"]')!;
  assert.equal(offCard.querySelector("[data-memory-status]")?.textContent, "Off");
  const emb = [...offCard.querySelectorAll("[data-row-line]")].find((r) => r.querySelector("[data-row-label]")?.textContent === "Embedder")!;
  assert.ok(emb.querySelector("[data-row-control] select") !== null, "the picker is the row's control");
  assert.ok(buttons(emb, "Turn on memory").length === 1, "Turn on sits where the row's action sits");
  assert.equal(offCard.querySelectorAll(".rounded-lg.border").length, 0, "no box inside the card");
  await off.done();
});

test("Start fresh: while its request runs the button is disabled and says it is working; a second press sends nothing", async () => {
  const realFetch = globalThis.fetch;
  const posts: string[] = [];
  let answer: (r: Response) => void = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") return realFetch(input, init);
    posts.push(String(input));
    return new Promise<Response>((r) => { answer = r; });
  }) as typeof fetch;
  const { el, done } = await mount("embeddings", simple());
  try {
    await click(buttons(el, "Change embedder…")[0]!);
    const go = () => el.querySelector<HTMLButtonElement>('form[aria-label="Start fresh"] button[type="submit"]')!;
    assert.equal(go().textContent, "Start fresh…");
    await click(go());
    assert.deepEqual(posts, ["/api/admin/ai/memory/start-fresh"]);
    assert.equal(go().textContent, "Starting fresh…");
    assert.equal(go().disabled, true);
    await click(go());
    assert.equal(posts.length, 1, "the second press sends nothing");
    await act(async () => { answer(new Response(JSON.stringify({ error: "refused" }), { status: 500 })); await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(go().textContent, "Start fresh…");
    assert.equal(go().disabled, false);
  } finally {
    globalThis.fetch = realFetch;
    await done();
  }
});

// The 2026-12-09 redesign: one row per task, its switch on the row and its prompt in the row's own
// "Edit prompt" fold (closed by default); no separate Prompts card.
const taskRow = (el: Element, id: string) => el.querySelector(`[data-slot="${id}"]`)!;
const typeInto = async (box: Element, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
};
const click = async (b: Element) => { await act(async () => { (b as HTMLElement).click(); await new Promise((r) => setTimeout(r, 0)); }); };

test("a task's switch and its prompt are both reached from the task's row; the fold is closed by default and opens", async () => {
  const { el, done } = await mount("automod", simple());
  assert.ok(el.querySelector('section[aria-label="Prompts"]') === null, "no Prompts card");
  const row = taskRow(el, "automod.classify");
  assert.ok(row.querySelector('[data-row-line] [role="switch"]'), "the switch on the task's line");
  const fold = row.querySelector("details") as HTMLDetailsElement;
  assert.ok(fold, "the task's fold");
  assert.equal(fold.querySelector("summary")?.textContent, "Edit prompt");
  assert.equal(fold.open, false, "closed by default");
  const box = fold.querySelector("textarea")!;
  assert.equal(box.getAttribute("aria-label"), "Automod policy");
  assert.equal(box.value, "Be careful.", "the default prompt in the box");
  assert.equal(el.querySelectorAll("textarea").length, 1, "the prompt box is in the fold and nowhere else");
  await click(fold.querySelector("summary")!);
  assert.equal(fold.open, true, "opens");
  dom.window.localStorage.clear();
  await done();
});

// The route and body are saveContent's, unchanged since the base commit (1d96991e): the same test,
// run against the base commit's AiPanel (Prompts card), sent the same call.
test("a saved prompt goes to the same route with the same body as before", async () => {
  sent.length = 0;
  const { el, done } = await mount("automod", simple());
  const box = el.querySelector('textarea[aria-label="Automod policy"]')!;
  await typeInto(box, "Hold threats for review.");
  const save = [...box.closest("form")!.querySelectorAll("button")].find((b) => b.textContent === "Save")!;
  assert.equal((save as HTMLButtonElement).disabled, false);
  await click(save);
  assert.deepEqual(sent, [{ url: "/api/admin/ai/content/prompt.automod.classify", method: "PUT", body: JSON.stringify({ body: "Hold threats for review." }), type: "application/json" }]);
  await done();
});

test("the row's Edited mark shows only when the saved prompt differs from the default", async () => {
  const p = (body: string | null) => simple({ prompts: [{ slot: "automod.classify", task: "automod.classify", label: "Automod policy", defaultPrompt: "Be careful.",
    own: body === null ? null : { body, updatedBy: "@casey:site.test", updatedAt: "2026-12-01T00:00:00Z" }, group: "product", help: null }] });
  for (const [body, shown] of [[null, false], ["Be careful.", false], ["Be strict.", true]] as const) {
    const { el, done } = await mount("automod", p(body));
    const row = taskRow(el, "automod.classify");
    assert.equal(!!row.querySelector("[data-row-line] [data-prompt-edited]"), shown, `own=${body}`);
    assert.equal(row.querySelector("[data-prompt-edited]")?.textContent ?? null, shown ? "Edited" : null);
    if (body !== null) assert.equal(buttons(row, "Revert to default").length, 1, "Reset is in the fold, as before");
    await done();
  }
});

test("Advanced puts the per-service list, Detect and the token cap inside the task's fold; Simple has none of them", async () => {
  const a = await mount("automod", advanced());
  const row = taskRow(a.el, "automod.classify");
  const fold = row.querySelector("details")!;
  assert.ok(fold.querySelector('[aria-label="Per service"]'), "per service in the fold");
  assert.ok(fold.querySelector('[aria-label="Max tokens for Automod check"]'), "token cap in the fold");
  assert.ok(fold.querySelector('select[aria-label="Connection for automod.classify"]'), "the route picker in the fold");
  for (const sel of ['[aria-label="Per service"]', '[aria-label="Max tokens for Automod check"]', 'select[aria-label="Connection for automod.classify"]']) {
    assert.equal(row.querySelectorAll(sel).length, 1, `${sel}: once, only in the fold`);
  }
  // Detect shows once a connection is picked: pick one, and it sits in the fold.
  const pick = fold.querySelector('select[aria-label="Connection for automod.classify"]') as HTMLSelectElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value")!.set!.call(pick, "anthropic");
    pick.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
  assert.equal(buttons(fold, "Detect").length, 1, "Detect in the fold");
  assert.equal(buttons(row, "Detect").length, 1, "and not on the row");
  await a.done();
  const s = await mount("automod", simple());
  const srow = taskRow(s.el, "automod.classify");
  assert.ok(srow.querySelector("details textarea"), "vacuity: Simple still has the prompt in the fold");
  assert.ok(srow.querySelector('[aria-label="Per service"]') === null);
  assert.ok(srow.querySelector('[aria-label^="Max tokens"]') === null);
  assert.ok(srow.querySelector('select[aria-label^="Connection for"]') === null);
  assert.equal(buttons(srow, "Detect").length, 0);
  await s.done();
});

test("a task with a prompt: its fold says \"Prompt and advanced\" in Advanced (it holds the route controls too), \"Edit prompt\" in Simple", async () => {
  const a = await mount("automod", advanced());
  const fold = taskRow(a.el, "automod.classify").querySelector("details")!;
  assert.ok(fold.querySelector('select[aria-label="Connection for automod.classify"]'), "vacuity: the route controls are in this fold");
  assert.equal(fold.querySelector("summary")?.textContent, "Prompt and advanced");
  await a.done();
  const s = await mount("automod", simple());
  assert.equal(taskRow(s.el, "automod.classify").querySelector("details summary")?.textContent, "Edit prompt");
  await s.done();
});

test("Help desk is one card: its switch saves helpdesk.enabled as before, and its picture is the card's second row", async () => {
  sent.length = 0;
  const { el, done } = await mount("helpdesk", simple());
  const card = el.querySelector('section[aria-label="Help desk"]')!;
  assert.ok(el.querySelector('section[aria-label="Help desk picture"]') === null, "no second card");
  const rows = [...card.querySelectorAll("[data-row-line]")].map((r) => r.querySelector("[data-row-label]")?.textContent);
  assert.deepEqual(rows, ["Answer with the AI", "Picture"]);
  assert.ok(card.querySelector("[data-helpdesk-picture] img"), "the picture in the card");
  await click(card.querySelector('[role="switch"]')!);
  assert.deepEqual(sent, [{ url: "/api/admin/instance/helpdesk.enabled", method: "PUT", body: JSON.stringify({ value: true }), type: "application/json" }]);
  // The help desk task carries its prompt and the reference text in its one fold, each named.
  const fold = taskRow(el, "helpdesk.answer").querySelector("details")!;
  assert.deepEqual([...fold.querySelectorAll("textarea")].map((t) => t.getAttribute("aria-label")), ["Help desk answers", "Help desk reference"]);
  await done();
});

test("Automod Test: slow means over half the time budget, and the note says that (task 103 review)", () => {
  const src = readFileSync(join(import.meta.dirname, "AiPanel.tsx"), "utf8");
  assert.match(src, /r\.latencyMs > budget \/ 2/, "vacuity: the rule is half the budget");
  assert.match(src, /` — over half its \$\{budget\} ms budget`/);
  assert.doesNotMatch(src, /too slow for its/);
});

// Task 88 (the row rules): the Chat bot card has ONE Save for its name and its behavior file,
// there and disabled until a change; its switch comes first and applies at once; a task is one line.
test("Chat Bot: the switch first, then one Save for the name and the behavior file; a task is one line with its switch and Test", async () => {
  const { el, done } = await mount("bot", simple());
  const card = el.querySelector('section[aria-label="Chat bot"]')!;
  const save = [...card.querySelectorAll("button")].filter((b) => b.textContent === "Save");
  assert.equal(save.length, 1, "one Save");
  assert.equal((save[0] as HTMLButtonElement).disabled, true, "disabled until a change");
  assert.equal(buttons(card, "Save behavior").length, 0, "no second Save");
  const sw = card.querySelector('[role="switch"]')!;
  const nameBox = card.querySelector("#bot-name")!;
  assert.ok(!!(sw.compareDocumentPosition(nameBox) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING), "the switch is above the boxes");
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(nameBox, "Helper");
    nameBox.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  assert.equal((save[0] as HTMLButtonElement).disabled, false);
  assert.match(card.querySelector("[data-card-save]")?.textContent ?? "", /1 change not saved/);
  const task = el.querySelector('[data-slot="bot.reply"]')!;
  const line = task.querySelector("[data-row-line]")!;
  assert.ok(line.querySelector('[role="switch"]') && buttons(line, "Test").length === 1, "the task's switch and Test on its line");
  await done();
});
