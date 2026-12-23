// What a blank name box says on the tip form — a REAL mount. The server shows a signed-in tipper's
// blank name as their account (tipCardIdentity.ts: display name, else localpart, with badges and
// styling), so the empty box's placeholder names it: "Shown as <account name>". Signed out it stays
// "Your name (optional)". The placeholder is a label only: what the form sends does not change.
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/features/support/tipNamePlaceholder.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

// Routes fetch by URL: /api/me answers with the account; everything else (emotes, prices, styling) empty.
let me: unknown = { signedIn: true, matrixId: "@casey:site.test", displayName: "Casey Rowe" };
const asked: string[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = (url: string) => {
  asked.push(String(url));
  const body = String(url) === "/api/me" ? me : {};
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
};

const { TipForm } = await import("./TipForm.tsx");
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
  const defaults: Parameters<typeof TipForm>[0] = { busy: false, signedIn: true, onSubmit: (d) => { last = d; } };
  act(() => root.render(React.createElement(TipForm, { ...defaults, ...props })));
  await settle();
  const nameBox = () => host.querySelector('input[aria-label="Your name"]') as HTMLInputElement;
  return {
    nameBox,
    clearName: () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
      act(() => { setter.call(nameBox(), ""); nameBox().dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    },
    tickAnonymous: () => {
      const label = [...host.querySelectorAll("label")].find((l) => /Tip anonymously/.test(l.textContent ?? ""))!;
      act(() => { (label.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    },
    submit: () => {
      const b = [...host.querySelectorAll("button")].find((x) => /^Tip \$/.test(x.textContent ?? "")) as HTMLButtonElement;
      act(() => { b.click(); });
      return last;
    },
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

// The draft a blank, named-by-account tip sent before this label existed.
const BLANK_DRAFT = { amount: 5, message: "", displayName: "", anonymous: false, announce: true, hideStyling: false };

test("signed in, empty box (the Support panel passes no name): the placeholder names the account, and the draft is unchanged", async () => {
  me = { signedIn: true, matrixId: "@casey:site.test", displayName: "Casey Rowe" };
  const m = await mount();
  assert.equal(m.nameBox().value, "", "vacuity: the box is empty");
  assert.equal(m.nameBox().placeholder, "Shown as Casey Rowe");
  assert.deepEqual(m.submit(), BLANK_DRAFT);
  m.unmount();
});

test("signed in, empty box, Tip anonymously ticked: the box no longer names the account (the card will say Anonymous)", async () => {
  me = { signedIn: true, matrixId: "@casey:site.test", displayName: "Casey Rowe" };
  const m = await mount();
  assert.equal(m.nameBox().placeholder, "Shown as Casey Rowe", "vacuity: it names the account before the tick");
  m.tickAnonymous();
  assert.equal(m.nameBox().placeholder, "Your name (optional)");
  assert.equal(m.submit()?.anonymous, true);
  m.unmount();
});

test("signed in with no display name: the placeholder names the account's localpart, as the stream does", async () => {
  me = { signedIn: true, matrixId: "@casey:site.test", displayName: null };
  const m = await mount();
  assert.equal(m.nameBox().placeholder, "Shown as casey");
  m.unmount();
});

test("/donate prefills the name; clearing the box shows who it will be shown as, and sends the same blank draft", async () => {
  me = { signedIn: true, matrixId: "@casey:site.test", displayName: "Casey Rowe" };
  const m = await mount({ initialName: "Casey Rowe" });
  assert.equal(m.nameBox().value, "Casey Rowe");
  m.clearName();
  assert.equal(m.nameBox().value, "");
  assert.equal(m.nameBox().placeholder, "Shown as Casey Rowe");
  assert.deepEqual(m.submit(), BLANK_DRAFT);
  m.unmount();
});

test("signed out: the placeholder stays \"Your name (optional)\", and the account is never asked for", async () => {
  asked.length = 0;
  const m = await mount({ signedIn: false });
  assert.equal(m.nameBox().placeholder, "Your name (optional)");
  assert.equal(asked.includes("/api/me"), false);
  assert.deepEqual(m.submit(), BLANK_DRAFT);
  m.unmount();
});
