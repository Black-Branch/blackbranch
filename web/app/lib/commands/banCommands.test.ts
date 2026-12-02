// The chat commands keep their meaning: `/ban` is permanent —
// the word says it — and `/timeout` defaults to 10 minutes. Driven through the real runner.
// Run: node --test app/lib/commands/banCommands.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import "../testTsx.ts";
const box = async () => (await import("../modPropagation.ts")).statusLines().at(-1)?.label ?? "";

const { createCommandRunner } = await import("./run.ts");

function stub() {
  const bodies: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/mod/ban") bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true, applied: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return bodies;
}
const mod = { isMod: true, isAdmin: false };
const runner = () => createCommandRunner({ setSendError: () => {}, showNotice: () => {} }).runCommand;

test("/ban is permanent: no duration is sent", async () => {
  const bodies = stub();
  await runner()("/ban casey being awful", mod);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0]!.durationMinutes, undefined);
  assert.equal(bodies[0]!.reason, "being awful");
});

test("/timeout defaults to 10 minutes; a typed length wins", async () => {
  const bodies = stub();
  await runner()("/timeout casey", mod);
  await runner()("/timeout casey 2h", mod);
  assert.deepEqual(bodies.map((b) => b.durationMinutes), [10, 120]);
});

// ─── task 111: the name as typed goes to the server, and what came back is said ───

function answering(answer: (url: string, body: Record<string, unknown>) => Response) {
  const sent: { url: string; method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    sent.push({ url: String(input), method: init?.method ?? "GET", body });
    return answer(String(input), body);
  }) as typeof fetch;
  return sent;
}
const said = () => {
  const out = { errors: [] as string[], notices: [] as string[] };
  const run = createCommandRunner({ setSendError: (m) => { if (m) out.errors.push(m); }, showNotice: (m) => { out.notices.push(m); } }).runCommand;
  return { out, run };
};

test("/ban, /timeout, /unban and /purge send the name AS TYPED (capitals, @) for the server to find", async () => {
  const sent = answering(() => Response.json({ ok: true, applied: true, batchId: "b", platforms: [], purged: 0 }));
  const { run } = said();
  await run("/ban Casey", mod);
  await run("/timeout @Casey 5m", mod);
  await run("/unban CASEY", mod);
  await run("/purge Casey", mod);
  assert.deepEqual(sent.filter((s) => s.url === "/api/mod/ban" || s.url === "/api/mod/purge").map((s) => [s.url, s.method, s.body.name, s.body.targetId]), [
    ["/api/mod/ban", "POST", "Casey", undefined],
    ["/api/mod/ban", "POST", "@Casey", undefined],
    ["/api/mod/ban", "DELETE", "CASEY", undefined],
    ["/api/mod/purge", "POST", "Casey", undefined],
  ]);
});

test("/ban of nobody says what was searched; a kept ban is not '✓ Banned'", async () => {
  const { out, run } = said();
  answering(() => Response.json({ error: "No one named “ghost”. Searched site accounts, site names, and Twitch, YouTube and Kick names." }, { status: 404 }));
  await run("/ban ghost", mod);
  assert.match(out.errors.at(-1) ?? "", /No one named “ghost”/);
  answering(() => Response.json({ ok: true, applied: false, kept: "permanent" }));
  await run("/timeout casey 5m", mod);
  assert.match(out.errors.at(-1) ?? "", /Kept the existing permanent ban/);
  assert.equal(out.notices.some((n) => /Timed out/.test(n)), false, "a kept ban read as a timeout");
});

test("/ban and /timeout say what was done in its own word", async () => {
  const { out, run } = said();
  answering(() => Response.json({ ok: true, applied: true, batchId: "b", platforms: [] }));
  const labels: string[] = [];
  await run("/ban casey", mod); labels.push(await box());
  await run("/timeout casey 10m", mod); labels.push(await box());
  assert.deepEqual(labels, ["Banned · casey", "Timed out 10 minutes · casey"]);
  // Task 112: the result is said in ONE place (the result box), never also as a line over the chat box.
  assert.deepEqual(out.notices, [], "the result shows twice: in the box and as a line above the chat box");
});

test("every typed moderation says WHO the server acted on, not what was typed", async () => {
  const { out, run } = said();
  const who = "Bob · YouTube · id …a1b2c3 · last line 4 min ago";
  answering(() => Response.json({ ok: true, applied: true, batchId: "b", platforms: [], purged: 2, who }));
  const labels: string[] = [];
  for (const cmd of ["/ban bob", "/timeout bob 10m", "/unban bob", "/purge bob"]) { await run(cmd, mod); labels.push(await box()); }
  assert.equal(out.notices.length, 0, out.notices.join("\n"));
  for (const n of labels) assert.ok(n.includes(who), n);
  assert.ok(labels.every((n) => !/ bob(\b|$)/.test(n.replace(who, ""))), "the typed text is not the one named");
});

test("a refusal's words go away when the next typed moderation succeeds (the result of the latest press only)", async () => {
  let shown: string | null = null;
  const run = createCommandRunner({ setSendError: (m) => { shown = m; }, showNotice: () => {} }).runCommand;
  answering(() => Response.json({ error: "No one named “bob”. Searched site accounts, site names, and Twitch, YouTube and Kick names." }, { status: 404 }));
  await run("/ban bob", mod);
  assert.match(shown ?? "", /No one named/);
  answering(() => Response.json({ ok: true, applied: true, batchId: "b", platforms: [], who: "Bob · YouTube · id …a1b2c3 · last line 4 min ago" }));
  await run("/ban 0123456789ab", mod);
  assert.equal(shown, null, "the old refusal still stood beside the new result");
});

// ─── fix round 2: several people → buttons, one press carries the command out for that person ───

const { statusLines, dismissLine } = await import("../modPropagation.ts");
const CHOICES = [{ id: "0123456789ab", label: "Wren · YouTube · id …6789ab · last line 2 min ago" },
  { id: "@wren:site.test", label: "Wren · site account · @wren · last line 9 days ago" }];
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
type Pickable = { choices?: { id: string; label: string }[]; pick?: (c: { id: string; label: string }) => void };

for (const [cmd, url, method, expect] of [
  ["/ban wren being awful", "/api/mod/ban", "POST", { reason: "being awful" }],
  ["/timeout wren 1h", "/api/mod/ban", "POST", { durationMinutes: 60 }],
  ["/unban wren", "/api/mod/ban", "DELETE", {}],
  ["/purge wren 1h", "/api/mod/purge", "POST", { windowMinutes: 60 }],
] as const) {
  test(`fix 2: ${cmd.split(" ")[0]} meeting several people offers them as buttons; one press carries the command out for that person`, async () => {
    for (const l of statusLines()) dismissLine(l.id);
    const sent = answering((_u, body) => body.name === "wren"
      ? Response.json({ error: "More than one person is named “wren”.", choices: CHOICES }, { status: 409 })
      : Response.json({ ok: true, applied: true, batchId: "b", platforms: [], purged: 1 }));
    const { out, run } = said();
    await run(cmd, mod);
    const line = statusLines().at(-1) as (ReturnType<typeof statusLines>[number] & Pickable) | undefined;
    assert.equal(line?.label, "More than one person is named “wren”.", "the box does not say what was met");
    assert.deepEqual(line?.choices?.map((c) => c.label), CHOICES.map((c) => c.label), "the choices are not offered as buttons");
    assert.equal(out.errors.some((e) => /0123456789ab|these ids/.test(e)), false, "the text list of ids is still shown");
    line!.pick!(CHOICES[1]!);
    await settle();
    const acts = sent.filter((s) => s.url === url);
    assert.equal(acts.length, 2, JSON.stringify(acts));
    assert.equal(acts[1]!.method, method);
    assert.equal(acts[1]!.body.name, undefined, "the pick was searched again by name");
    assert.equal(acts[1]!.body.targetId, "@wren:site.test");
    for (const [k, v] of Object.entries(expect)) assert.equal(acts[1]!.body[k], v, `${k} was lost on the pick`);
    assert.ok((await box()).includes(CHOICES[1]!.label), `the result does not name the one picked: ${await box()}`);
    assert.deepEqual(out.notices, [], "the result shows twice");
    assert.equal(statusLines().some((l) => (l as Pickable).choices), false, "the choices stayed after the pick");
  });
}

test("fix 2: a person of several accounts, picked from a typed command's buttons, is sent with every account", async () => {
  for (const l of statusLines()) dismissLine(l.id);
  const person = { id: "0123456789ab", label: "Wren · site account · id …6789ab · last line 2 min ago", accountIds: ["@wren:site.test", "@wren2:site.test"] };
  const sent = answering((_u, body) => body.name === "wren"
    ? Response.json({ error: "More than one person is named “wren”.", choices: [person, CHOICES[1]] }, { status: 409 })
    : Response.json({ ok: true, applied: true, batchId: "b", platforms: [] }));
  const { run } = said();
  await run("/ban wren", mod);
  const line = statusLines().at(-1) as (ReturnType<typeof statusLines>[number] & Pickable) | undefined;
  line!.pick!(line!.choices![0]!);
  await settle();
  const acts = sent.filter((s) => s.url === "/api/mod/ban");
  assert.deepEqual([acts[1]?.body.canonicalId, acts[1]?.body.accountIds], [person.id, person.accountIds]);
});

test("fix 3: a typed command whose pick reached several site accounts says so in the server's words, naming each", async () => {
  for (const l of statusLines()) dismissLine(l.id);
  const both = { id: "0123456789ab", label: "Both site accounts: Wren · @wren, Wren · @wren2", accountIds: ["@wren:site.test", "@wren2:site.test"] };
  const reached = "Both site accounts: Wren · @wren, Wren B · @wren2";
  answering((_u, body) => body.name === "wren"
    ? Response.json({ error: "More than one person is named “wren”.", choices: [CHOICES[1], both] }, { status: 409 })
    : Response.json({ ok: true, applied: true, batchId: "b", platforms: [], accounts: 2, who: reached }));
  const { out, run } = said();
  await run("/ban wren", mod);
  const line = statusLines().at(-1) as (ReturnType<typeof statusLines>[number] & Pickable) | undefined;
  line!.pick!(line!.choices!.find((c) => c.id === both.id)!);
  await settle();
  assert.deepEqual(out.notices, [], out.notices.join("\n"));
  assert.equal(statusLines().at(-1)?.label, `Banned · ${reached}`);
});
