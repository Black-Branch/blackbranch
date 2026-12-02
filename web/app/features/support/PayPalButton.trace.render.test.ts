// Task 89 item 1, mounted: every refused PayPal/Venmo step leaves ONE row in site.client_errors
// (source "paypal": the step and PayPal's code/class only), a cancel is recorded as a cancel and
// shows nothing, and the person reads a plain sentence that says "You were not charged" only where
// no money can have moved (paypalOutcome.ts). No test calls PayPal: the SDK is a fake global whose
// config callbacks are driven by hand, as in PayPalButton.render.test.ts.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/support/PayPalButton.trace.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

const { PayPalButton, _resetPaypalSdkForTests } = await import("./PayPalButton.tsx");
const { _resetClientErrorThrottle } = await import("../../lib/clientError.ts");
const { createRoot } = await import("react-dom/client");

type Config = {
  onClick: (data: unknown, actions: { reject?: () => unknown } | undefined) => unknown;
  createOrder: () => Promise<string>;
  onApprove: (data: { orderID: string }) => Promise<void>;
  onError: (err: unknown) => void;
  onCancel: () => void;
};

const DRAFT = { amount: 5, message: "", displayName: "", anonymous: false, announce: true };

function setup(route: (url: string) => Promise<Response> | Response) {
  const reports: { source: string; message: string; stack?: string }[] = [];
  const configs: Config[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/api/client-error")) { reports.push(JSON.parse(String(init?.body))); return new Response("{}", { status: 200 }); }
    return route(u);
  };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  let locked: boolean[] = [];
  let captured = 0;
  const render = (via: "paypal" | "venmo", cardAvailable: boolean) => act(() => root.render(React.createElement(PayPalButton, {
    clientId: "cid", fundingSource: via, valid: true, getDraft: () => DRAFT, purpose: "tip", cardAvailable,
    onLockChange: (l: boolean) => { locked.push(l); }, onCaptured: () => { captured += 1; },
  })));
  return {
    reports, host, configs,
    get locked() { return locked; }, get captured() { return captured; },
    async mount(via: "paypal" | "venmo" = "paypal", cardAvailable = true) {
      render(via, cardAvailable);
      const script = dom.window.document.querySelector('script[src*="paypal.com/sdk/js"]')!;
      await act(async () => {
        (window as unknown as { paypal: unknown }).paypal = {
          FUNDING: { PAYPAL: "paypal", VENMO: "venmo" },
          Buttons: (c: Config) => { configs.push(c); return { render: () => {}, close: () => {} }; },
        };
        script.dispatchEvent(new dom.window.Event("load"));
      });
      locked = [];
      return configs[0]!;
    },
    alert: () => host.querySelector('[role="alert"]')?.textContent ?? null,
    unmount: () => { act(() => root.unmount()); host.remove(); },
  };
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const okOrder = (u: string) => u.includes("/paypal/order") ? new Response(JSON.stringify({ orderId: "ABCDEFGHIJKLMNOPQ" }), { status: 200 }) : new Response("?", { status: 404 });

test.beforeEach(() => {
  resetStorage();
  delete (window as unknown as { paypal?: unknown }).paypal;
  dom.window.document.querySelector('script[src*="paypal.com/sdk/js"]')?.remove();
  _resetPaypalSdkForTests();
  _resetClientErrorThrottle();
});

test("PayPal's window erroring before approval: 'not charged', one row with the class only — never PayPal's text", async () => {
  const h = setup(okOrder);
  const c = await h.mount();
  try {
    c.onClick(null, {});
    await act(async () => { await c.createOrder(); });
    act(() => c.onError(new Error("Payer Jane Doe <jane@example.test>: something broke")));
    await flush();
    assert.equal(h.alert(), "PayPal did not complete this payment. You were not charged. Try a card, or try again.");
    assert.equal(h.reports.length, 1);
    assert.equal(h.reports[0]!.source, "paypal");
    assert.equal(h.reports[0]!.message, "paypal sdk: error class=other via=paypal for=tip");
    assert.equal(h.reports[0]!.stack, undefined, "no stack: it would carry PayPal's message");
    assert.deepEqual(h.locked, [true, false], "locked on click, unlocked on the error");
  } finally { h.unmount(); }
});

test("Venmo is named as Venmo; without a card option the sentence does not offer one", async () => {
  const h = setup(okOrder);
  const c = await h.mount("venmo", false);
  try {
    c.onClick(null, {});
    act(() => c.onError(new Error("INSTRUMENT_DECLINED")));
    await flush();
    assert.equal(h.alert(), "Venmo did not complete this payment. You were not charged. Try again.");
    assert.equal(h.reports[0]!.message, "paypal sdk: error class=paypal_code code=INSTRUMENT_DECLINED via=venmo for=tip");
  } finally { h.unmount(); }
});

test("a person closing the window is a cancel: nothing shown, recorded as a cancel (onCancel and the popup-close onError alike)", async () => {
  const h = setup(okOrder);
  const c = await h.mount();
  try {
    c.onClick(null, {});
    act(() => c.onCancel());
    c.onClick(null, {});
    act(() => c.onError(new Error("Detected popup close")));
    await flush();
    assert.equal(h.alert(), null, "a cancel shows nothing new");
    assert.deepEqual(h.reports.map((r) => r.message), [
      "paypal cancel: cancel via=paypal for=tip",
      "paypal cancel: cancel class=popup_closed via=paypal for=tip",
    ]);
  } finally { h.unmount(); }
});

test("our capture refusing with charged=no: 'not charged', and the row carries the status", async () => {
  const h = setup((u) => u.includes("/paypal/capture") ? new Response(JSON.stringify({ error: "capture_failed", charged: "no" }), { status: 502 }) : okOrder(u));
  const c = await h.mount();
  try {
    c.onClick(null, {});
    await act(async () => { await c.onApprove({ orderID: "ABCDEFGHIJKLMNOPQ" }); });
    assert.equal(h.alert(), "PayPal did not complete this payment. You were not charged. Try a card, or try again.");
    assert.equal(h.reports.at(-1)!.message, "paypal capture: refused status=502 charged=no via=paypal for=tip");
    assert.equal(h.captured, 0);
  } finally { h.unmount(); }
});

test("a capture we cannot read (PayPal 5xx, or no answer): check PayPal before retrying — never 'not charged'", async () => {
  for (const answer of [() => new Response(JSON.stringify({ error: "capture_failed", charged: "unknown" }), { status: 502 }), () => { throw new TypeError("Failed to fetch"); }]) {
    _resetClientErrorThrottle();
    delete (window as unknown as { paypal?: unknown }).paypal;
    dom.window.document.querySelector('script[src*="paypal.com/sdk/js"]')?.remove();
    _resetPaypalSdkForTests();
    const h = setup((u) => u.includes("/paypal/capture") ? answer() : okOrder(u));
    const c = await h.mount();
    try {
      c.onClick(null, {});
      await act(async () => { await c.onApprove({ orderID: "ABCDEFGHIJKLMNOPQ" }); });
      assert.equal(h.alert(), "We couldn't confirm this payment with PayPal. Check your PayPal account before you try again, so you aren't charged twice.");
      assert.match(h.reports.at(-1)!.message, /^paypal capture: (refused status=502|error class=network) charged=unknown via=paypal for=tip$/);
    } finally { h.unmount(); }
  }
});

test("an SDK error AFTER the capture started cannot say 'not charged'", async () => {
  let release: (r: Response) => void = () => {};
  const h = setup((u) => u.includes("/paypal/capture") ? new Promise<Response>((r) => { release = r; }) : okOrder(u));
  const c = await h.mount();
  try {
    c.onClick(null, {});
    let approving: Promise<void> = Promise.resolve();
    act(() => { approving = c.onApprove({ orderID: "ABCDEFGHIJKLMNOPQ" }); });
    act(() => c.onError(new Error("window went away")));
    assert.match(h.alert() ?? "", /^We couldn't confirm this payment with PayPal/);
    release(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await act(async () => { await approving; });
  } finally { h.unmount(); }
});

test("our order route refusing keeps its own words, and the SDK's onError after it does not overwrite them", async () => {
  const h = setup((u) => u.includes("/paypal/order") ? new Response("A $5.00 tip carries a message of up to 50 characters.", { status: 400 }) : new Response("?", { status: 404 }));
  const c = await h.mount();
  try {
    c.onClick(null, {});
    await act(async () => { await c.createOrder().catch(() => {}); });
    act(() => c.onError(new Error("order failed")));
    await flush();
    assert.equal(h.alert(), "A $5.00 tip carries a message of up to 50 characters.");
    assert.deepEqual(h.reports.map((r) => r.message), ["paypal order: refused status=400 via=paypal for=tip"], "one row for the one refusal");
  } finally { h.unmount(); }
});

test("retry: after a refused capture, the next press clears the sentence and a good capture goes through", async () => {
  let first = true;
  const h = setup((u) => {
    if (!u.includes("/paypal/capture")) return okOrder(u);
    if (first) { first = false; return new Response(JSON.stringify({ error: "capture_failed", charged: "no" }), { status: 502 }); }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  const c = await h.mount();
  try {
    c.onClick(null, {});
    await act(async () => { await c.onApprove({ orderID: "ABCDEFGHIJKLMNOPQ" }); });
    assert.ok(h.alert());
    c.onClick(null, {});
    await act(async () => { await c.createOrder(); });
    assert.equal(h.alert(), null, "a new attempt starts clean");
    await act(async () => { await c.onApprove({ orderID: "ABCDEFGHIJKLMNOQQ" }); });
    assert.equal(h.captured, 1);
    assert.equal(h.alert(), null);
  } finally { h.unmount(); }
});
