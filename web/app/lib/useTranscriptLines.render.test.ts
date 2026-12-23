// A past stream's subtitles when a transcript window is not answered — the hook RUN, on mocked
// timers, against a fake fetch. Before 2026-12-16 a window whose read failed (the signed-out limit
// of 20 a minute, many seeks, many people behind one address) counted as read with no lines and
// was not asked again until the position left it: up to two minutes with no subtitles.
//
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/lib/useTranscriptLines.render.test.ts

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { React, act } from "./testDom.ts";
import "./testTsx.ts";

const { useTranscriptLines } = await import("@/app/lib/useTranscriptLines");
const { createRoot } = await import("react-dom/client");

type Line = { a: number; b: number; speaker: string | null; text: string };
const g = globalThis as Record<string, unknown>;
const asked: string[] = [];
let answers: ("fail" | "ok")[] = [];
g.fetch = (url: string) => {
  asked.push(String(url));
  const step = answers.shift() ?? "ok";
  if (step === "fail") return Promise.resolve(new Response("slow down", { status: 429 }));
  const u = new URL(String(url), "https://example.org");
  const from = Number(u.searchParams.get("from"));
  const lines: Line[] = [{ a: from + 1, b: from + 5, speaker: null, text: `line at ${from + 1}` }];
  return Promise.resolve(new Response(JSON.stringify({ lines }), { status: 200, headers: { "content-type": "application/json" } }));
};

async function flush() {
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
}

function mountAt(t: { mock: typeof mock }, pos: number) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  asked.length = 0;
  let seen: Line[] = [];
  let setPos: (n: number) => void = () => {};
  function Probe() {
    const [p, sp] = React.useState(pos);
    setPos = sp;
    seen = useTranscriptLines(true, "s1", "en", p) as Line[];
    return null;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  return {
    render: async () => { await act(async () => { root.render(React.createElement(Probe)); }); await flush(); },
    tick: async (ms: number) => { await act(async () => { t.mock.timers.tick(ms); }); await flush(); },
    lines: () => seen,
    move: async (n: number) => { await act(async () => { setPos(n); }); await flush(); },
    unmount: async () => { await act(async () => { root.unmount(); }); },
  };
}

test("a window that was not answered is asked again within 15 s, while the position stays inside it", async (t) => {
  answers = ["fail"];
  // windowAt(250) is 0–360; its step ahead is due from 300.
  const h = mountAt(t, 250);
  await h.render();
  await h.tick(250);
  assert.equal(asked.length, 1, "the window was read");
  assert.equal(h.lines().length, 0, "refused: nothing to show yet");
  await h.tick(14_000);
  await h.move(260);
  assert.equal(asked.length, 1, "not hammered: one try per 15 s");
  await h.tick(1_000);
  await h.tick(250);
  assert.equal(asked.length, 2, "asked again without leaving the window");
  assert.equal(asked[0], asked[1], "the same window");
  assert.ok(h.lines().length > 0, "the subtitles show");
  await h.unmount();
});

test("a step ahead that was not answered is asked again", async (t) => {
  answers = ["ok", "fail"];
  const h = mountAt(t, 250);
  await h.render();
  await h.tick(250);
  assert.equal(asked.length, 1);
  const first = h.lines().length;
  assert.ok(first > 0);
  // Near the held window's end (windowAt(300) ends at 360): the step ahead is read and refused.
  await h.move(310);
  await h.tick(0);
  assert.equal(asked.length, 2, "the step ahead was asked");
  await h.tick(15_000);
  await h.tick(0);
  assert.equal(asked.length, 3, "the refused step is asked again");
  assert.equal(asked[1], asked[2]);
  assert.ok(h.lines().some((l) => l.a === 361), "the step's line arrived");
  assert.ok(h.lines().some((l) => l.a < 360), "the lines already held stay");
  await h.unmount();
});

test("an answered window is not asked again", async (t) => {
  answers = ["ok"];
  const h = mountAt(t, 250);
  await h.render();
  await h.tick(250);
  await h.tick(60_000);
  assert.equal(asked.length, 1);
  await h.unmount();
});
