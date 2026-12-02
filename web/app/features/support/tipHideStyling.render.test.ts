// "Hide my username styling" on the tip form (ADR 0150) — a REAL mount: what a tipper sees and
// what the form sends. Signed in only; off by default; pre-ticked from the account's remembered
// choice; every change remembered at once; the choice rides the draft to both checkout bodies;
// anonymous greys it out; a quiet points purchase never carries it. The words say "styling", never
// "anonymous".
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/features/support/tipHideStyling.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

// Routes fetch by URL: the remembered choice, its save, and everything else (emotes, prices) empty.
let remembered: unknown = { hideStyling: false };
const puts: unknown[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
  if (String(url) === "/api/me/tip-styling" && init?.method === "PUT") puts.push(JSON.parse(String(init.body)));
  const body = String(url) === "/api/me/tip-styling" && init?.method !== "PUT" ? remembered : {};
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
};

const { TipForm } = await import("./TipForm.tsx");
const { checkoutRequestFor } = await import("./tipCheckout.ts");
type Draft = Parameters<Parameters<typeof TipForm>[0]["onSubmit"]>[0];
const { createRoot } = await import("react-dom/client");

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

async function mount(props: Partial<Parameters<typeof TipForm>[0]> = {}) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  let last: Draft | null = null;
  const defaults: Parameters<typeof TipForm>[0] = { busy: false, signedIn: true, initialName: "Casey", onSubmit: (d) => { last = d; } };
  act(() => root.render(React.createElement(TipForm, { ...defaults, ...props })));
  await settle();
  return {
    host,
    submit: () => { act(() => { submitButton(host).click(); }); return last; },
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

function box(host: HTMLElement, label: string): HTMLInputElement | null {
  return ([...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[])
    .find((el) => el.closest("label")?.textContent?.trim() === label) ?? null;
}
const hideBox = (host: HTMLElement) => box(host, "Hide my username styling");
const anonBox = (host: HTMLElement) => box(host, "Tip anonymously");
function submitButton(host: HTMLElement) {
  return [...host.querySelectorAll("button")].find((b) => /^(Tip \$|Buy |Starting)/.test(b.textContent ?? "")) as HTMLButtonElement;
}
function click(el: HTMLElement) { act(() => { el.click(); }); }

test("signed out: no hide-styling box (a typed-name card is plain already), and the draft never carries it", async () => {
  remembered = { hideStyling: true };
  const m = await mount({ signedIn: false });
  assert.ok(anonBox(m.host), "vacuity: the anonymous box rendered");
  assert.equal(hideBox(m.host), null);
  assert.equal(m.submit()?.hideStyling, false);
  m.unmount();
});

test("signed in: the box shows, off by default, named for styling and never anonymous, with no line under it", async () => {
  remembered = { hideStyling: false };
  const m = await mount();
  const b = hideBox(m.host);
  assert.ok(b, "the hide-styling box did not render");
  assert.equal(b!.checked, false);
  // Task 105: the label is the whole of it — no helper line, nothing it is described by.
  assert.equal(b!.closest("label")!.textContent?.trim(), "Hide my username styling");
  assert.ok(b!.getAttribute("aria-describedby") === null, "no helper line describes the box");
  assert.ok(!(m.host.textContent ?? "").includes("no badges, colors, font or picture"), "the old helper line is gone");
  assert.doesNotMatch(b!.closest("label")!.textContent ?? "", /anonym/i);
  assert.equal(m.submit()?.hideStyling, false);
  m.unmount();
});

test("remembered: the account's saved choice pre-ticks the box, and the tip carries it", async () => {
  remembered = { hideStyling: true };
  const m = await mount();
  assert.equal(hideBox(m.host)!.checked, true, "the remembered choice did not pre-tick the box");
  const d = m.submit()!;
  assert.equal(d.hideStyling, true);
  assert.equal(d.displayName, "Casey", "the tipper's own name still shows");
  m.unmount();
});

test("saved: ticking and unticking each remember the choice at once", async () => {
  remembered = { hideStyling: false };
  puts.length = 0;
  const m = await mount();
  click(hideBox(m.host)!);
  await settle();
  click(hideBox(m.host)!);
  await settle();
  assert.deepEqual(puts, [{ hideStyling: true }, { hideStyling: false }]);
  m.unmount();
});

test("the choice reaches both checkout bodies — card (donate) and PayPal — beside, not instead of, the name", async () => {
  remembered = { hideStyling: true };
  const m = await mount();
  const d = m.submit()!;
  const req = checkoutRequestFor(d);
  assert.equal(req.endpoint, "/api/billing/donate");
  assert.equal(req.body.hideStyling, true);
  assert.equal(req.body.displayName, "Casey");
  m.unmount();
});

test("anonymous greys the box out and the tip does not carry it; a quiet purchase never carries it", async () => {
  remembered = { hideStyling: true };
  const m = await mount();
  click(anonBox(m.host)!);
  assert.equal(hideBox(m.host)!.disabled, true);
  assert.equal(hideBox(m.host)!.checked, false);
  const d = m.submit()!;
  assert.equal(d.anonymous, true);
  assert.equal(d.hideStyling, false);
  m.unmount();
  const q = await mount({ initialAnnounce: false });
  assert.equal(hideBox(q.host), null, "a quiet purchase has no name, so no styling box");
  assert.equal(q.submit()?.hideStyling, false);
  q.unmount();
});

test("retry: back from a declined checkout, the remembered draft wins over the saved choice", async () => {
  remembered = { hideStyling: false };
  const m = await mount({ initialDraft: { amount: 5, message: "", displayName: "Casey", anonymous: false, announce: true, hideStyling: true } });
  assert.equal(hideBox(m.host)!.checked, true, "the draft's choice was lost on remount");
  assert.equal(m.submit()?.hideStyling, true);
  m.unmount();
});

test("a choice made before the saved one arrives is not overwritten by it", async () => {
  // The read lands after the person has already unticked: theirs stands.
  let release: (v: Response) => void = () => {};
  const real = globalThis.fetch;
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) =>
    String(url) === "/api/me/tip-styling" && init?.method !== "PUT"
      ? new Promise<Response>((r) => { release = r; })
      : real(url, init);
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(TipForm, { busy: false, signedIn: true, initialName: "Casey", onSubmit: () => {} })));
  click(hideBox(host)!); // on
  click(hideBox(host)!); // off again
  await act(async () => { release(new Response(JSON.stringify({ hideStyling: true }), { status: 200 })); });
  await settle();
  assert.equal(hideBox(host)!.checked, false, "the late saved value overwrote the person's own choice");
  act(() => root.unmount());
  host.remove();
  (globalThis as unknown as { fetch: unknown }).fetch = real;
});
