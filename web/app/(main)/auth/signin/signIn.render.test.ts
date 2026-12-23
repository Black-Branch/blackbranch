// The sign-in page follows the install's settings: the "another server" box only when federated
// sign-in is on (and in allowlist mode it says only some servers may), and the line about new
// accounts says what the homeserver's sign-up actually is.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test "app/(main)/auth/signin/signIn.render.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "../../../lib/testTsx.ts";
import { signupState, signupLine, federatedLine } from "./signInOptions.ts";
import { stripComments } from "../../../lib/testSource.ts";
const { default: SignInForm } = await import("./SignInForm.tsx");

const html = (federated: "off" | "on" | "allowlist", signup: "open" | "closed" | "paused" | "unknown") =>
  renderToStaticMarkup(createElement(SignInForm, { options: { federated, signup } }));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("federated sign-in off (the default): no box, no divider, no Matrix id field", () => {
  const out = html("off", "open");
  assert.doesNotMatch(out, /another server/);
  assert.doesNotMatch(out, /@you:matrix\.org/);
  assert.doesNotMatch(out, /data-federated/);
  assert.match(out, />Sign in</, "the site's own sign-in stays");
});

test("on: the box is offered; allowlist: it says only some servers may use it", () => {
  const on = html("on", "open");
  assert.match(on, /Have a Matrix account on another server\?/);
  assert.match(on, /data-federated="on"/);
  assert.doesNotMatch(on, /Only accounts on the servers this site allows/);
  const allow = html("allowlist", "open");
  assert.match(allow, /data-federated="allowlist"/);
  assert.match(allow, /Only accounts on the servers this site allows can sign in this way\./);
});

// Task 65: one clear path. Sign-up open: "Create account" beside "Sign in", equal, and it lands on
// the account server's own register screen (prompt=create). Closed or not known: no button that
// would lead nowhere, and the line says which.
test("sign-up open: Sign in and an equal Create account; closed or not known: Sign in alone", () => {
  const open = html("off", "open");
  const buttons = [...open.matchAll(/<button[^>]*class="([^"]*)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[2], m[1]]);
  const signIn = buttons.find(([t]) => t === "Sign in");
  const create = buttons.find(([t]) => t === "Create account");
  assert.ok(signIn && create, `both buttons: ${JSON.stringify(buttons.map(([t]) => t))}`);
  assert.equal(create![1], signIn![1], "equal: the same button, not a small link");
  assert.match(open, /data-signup-line="open"[^>]*>New here\? Create account makes your free [^<]* account\.</);
  for (const state of ["closed", "paused", "unknown"] as const) {
    assert.doesNotMatch(html("off", state), />Create account</, state);
  }
  assert.match(html("off", "closed"), /New accounts are not open on [^<]* right now — existing accounts can sign in\./);
  // The raid switch on: the callback's own sentence, before anyone makes an account to be refused.
  assert.match(html("off", "paused"), /data-signup-line="paused"[^>]*>New accounts are paused on this site right now\.</);
  // Not knowable: no promise either way — no line at all (the old "If … is taking new accounts").
  assert.doesNotMatch(html("off", "unknown"), /data-signup-line|taking new accounts|not open/);
});

test("the other-server sign-in stays, folded below this site's own: not the first thing a newcomer reads", () => {
  const on = html("on", "open");
  const own = on.indexOf(">Create account<");
  const other = on.indexOf("Matrix account on another server");
  assert.ok(own >= 0 && other > own, "this site's buttons come first");
  assert.match(on, /<details[^>]*data-federated="on"[^>]*><summary[^>]*>Have a Matrix account on another server\?<\/summary>/, "folded behind its own line");
  assert.doesNotMatch(on, /<details[^>]*open/, "closed until asked");
  assert.match(on, new RegExp(esc('placeholder="@you:matrix.org"')), "the box itself is unchanged");
});

const OPEN_GATE = { allowed: true, existing: false } as const;
const PAUSED = { allowed: false, reason: "signups_disabled" } as const;
const UNREADABLE = { allowed: false, reason: "unavailable" } as const;
test("sign-up state: the bundle's rule (closed until setup is done, unset = closed); elsewhere what the server advertises", () => {
  const st = (o: { bundle: boolean; registration: string | null; setupDone: boolean; advertised: boolean | null }, gate: Parameters<typeof signupState>[0]["gate"] = OPEN_GATE) => signupState({ ...o, gate });
  assert.equal(st({ bundle: true, registration: "open", setupDone: true, advertised: true }), "open");
  assert.equal(st({ bundle: true, registration: "open", setupDone: true, advertised: null }), "open", "the bundle's own setting stands when discovery is down");
  assert.equal(st({ bundle: true, registration: "open", setupDone: true, advertised: false }), "closed", "the bundle ties password and provider sign-up together: MAS saying no means no");
  assert.equal(st({ bundle: true, registration: null, setupDone: true, advertised: true }), "closed", "unset = closed");
  assert.equal(st({ bundle: true, registration: "open", setupDone: false, advertised: true }), "closed", "always closed while setup runs");
  // A homeserver run elsewhere (not by the bundle) keeps its own setting; the site reads what it advertises.
  assert.equal(st({ bundle: false, registration: "open", setupDone: true, advertised: true }), "open");
  // N3: MAS lists `create` only for PASSWORD sign-up; such a server may still take new people through
  // Google/Discord/Twitch, which the site cannot read there. Not knowable — never "closed".
  assert.equal(st({ bundle: false, registration: null, setupDone: true, advertised: false }), "unknown");
  assert.equal(st({ bundle: false, registration: "open", setupDone: true, advertised: null }), "unknown", "not stated: not known");
  // N1: the raid switch wins everywhere, through the callback's own gate; an unreadable gate is no promise.
  for (const o of [{ bundle: true, registration: "open", setupDone: true, advertised: true }, { bundle: false, registration: null, setupDone: true, advertised: true }]) {
    assert.equal(st(o, PAUSED), "paused");
    assert.equal(st(o, UNREADABLE), "unknown");
  }
  assert.equal(federatedLine("off"), null);
  assert.equal(signupLine("open", "Site")?.includes("Site"), true);
});

test("the page reads the settings per request and passes them in", () => {
  const page = stripComments(readFileSync(join(import.meta.dirname, "page.tsx"), "utf8"));
  assert.match(page, /export const dynamic = "force-dynamic";/);
  assert.match(page, /federated: federatedSignInMode\(\),/);
  assert.match(page, /registration: instanceString\("matrix\.registration"\),/);
  assert.match(page, /bundle: hostRequestsAvailable\(\),/);
  assert.match(page, /advertised: \(await authMetadataOrNull\(\)\)\?\.signupAdvertised \?\? null,/);
  // N1: the SAME gate the callbacks run (lockdown.ts), for nobody in particular — one predicate, not a copy.
  assert.match(page, /import \{ checkSignupAllowed \} from "@\/app\/lib\/lockdown";/);
  assert.match(page, /gate: await checkSignupAllowed\(null\),/);
  assert.doesNotMatch(page, /lockdown_now|signups_disabled/, "no second reading of the switch");
  assert.match(page, /<SignInForm options=\{\{[\s\S]*\}\} \/>\s*\);\s*\}\s*$/, "read to its end");
});

// ── A sign-in the callback refused comes back as ?error=<code>; the page says why ─────────────────
// The two codes both callbacks send when a NEW account is refused (lib/lockdown.ts) concern the
// site's own sign-in, so they show under the main button whatever the federated setting is.
const { dom, React, act } = await import("../../../lib/testDom.ts");
const { createRoot } = await import("react-dom/client");
// next/link's prefetch observer reaches for `self` (a browser global jsdom does not install).
(globalThis as unknown as { self: unknown }).self ??= globalThis;

async function mountAt(search: string, federated: "off" | "on" = "off", signup: "open" | "closed" | "paused" | "unknown" = "open") {
  dom.reconfigure({ url: `https://example.org/auth/signin${search}` });
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(SignInForm, { options: { federated, signup } })); });
  await act(async () => { await Promise.resolve(); });
  const red = () => [...container.querySelectorAll("p.text-red-400")].map((p) => p.textContent);
  return { container, root, red };
}

test("?error=signups_disabled / unavailable → the sentence, under the main button, federated off or on", async () => {
  for (const federated of ["off", "on"] as const) {
    const paused = await mountAt("?error=signups_disabled", federated);
    assert.deepEqual(paused.red(), ["New accounts are paused on this site right now."]);
    const main = [...paused.container.querySelectorAll("button")].find((b) => b.textContent === "Sign in")!.parentElement!;
    assert.equal(main.querySelector("p.text-red-400")?.textContent, "New accounts are paused on this site right now.",
      `under the main button (federated ${federated})`);
    await act(async () => paused.root.unmount());
    const down = await mountAt("?error=unavailable", federated);
    assert.deepEqual(down.red(), ["Sign-in is unavailable right now — try again in a few minutes."]);
    await act(async () => down.root.unmount());
  }
  const plain = await mountAt("");
  assert.deepEqual(plain.red(), [], "no ?error: nothing said");
  await act(async () => plain.root.unmount());
});

// Sign-up paused and the callback refused a new account: the red sentence and the grey line are the
// same words, so the page says them once (the red one). Any other refusal keeps the grey line.
test("sign-up paused + ?error=signups_disabled: the sentence once; another refusal keeps the grey line", async () => {
  const PAUSED_LINE = "New accounts are paused on this site right now.";
  const said = (c: Element) => [...c.querySelectorAll("p")].map((p) => p.textContent).filter((t) => t === PAUSED_LINE);
  const paused = await mountAt("?error=signups_disabled", "off", "paused");
  assert.deepEqual(paused.red(), [PAUSED_LINE]);
  assert.equal(said(paused.container).length, 1, "said once");
  assert.equal(paused.container.querySelector("[data-signup-line]"), null, "no grey line under it");
  await act(async () => paused.root.unmount());
  const cancelled = await mountAt("?error=cancelled", "off", "paused");
  assert.deepEqual(cancelled.red(), ["Sign-in was canceled."]);
  assert.equal(cancelled.container.querySelector('[data-signup-line="paused"]')?.textContent, PAUSED_LINE, "a different refusal: the grey line stays");
  await act(async () => cancelled.root.unmount());
  const plain = await mountAt("", "off", "paused");
  assert.equal(plain.container.querySelector('[data-signup-line="paused"]')?.textContent, PAUSED_LINE, "no refusal: the grey line stays");
  await act(async () => plain.root.unmount());
});

// Every code the two callbacks send (app/api/auth/mas-callback, matrix-callback and the
// federatedSignIn.ts outcomes they pass on) says one sentence; a code named nowhere says one too.
const CALLBACK_CODES = [
  "cancelled", "invalid_callback", "session_expired", "invalid_state", "state_mismatch", "signin_unavailable",
  "token_exchange_failed", "whoami_failed", "device_mismatch", "unavailable", "signups_disabled", "rate_limited",
  "own_server", "issuer_mismatch", "homeserver_mismatch", "invalid_mxid", "server_mismatch", "federated_signin_disabled",
  "a_code_not_known",
];
test("?error=<every code a callback sends> → one sentence; cancelled, expired and device mismatch in their own words", async () => {
  for (const code of CALLBACK_CODES) {
    const m = await mountAt(`?error=${code}`);
    const said = m.red();
    assert.equal(said.length, 1, `${code}: ${JSON.stringify(said)}`);
    assert.ok((said[0] ?? "").length > 0, code);
    await act(async () => m.root.unmount());
  }
  const words: Array<[string, string]> = [
    ["cancelled", "Sign-in was canceled."],
    ["session_expired", "Sign-in took too long — try again."],
    ["device_mismatch", "The account server signed in another device — try again."],
    ["state_mismatch", "Sign-in didn't finish — try again."],
  ];
  for (const [code, line] of words) {
    const m = await mountAt(`?error=${code}`, "on");
    const main = [...m.container.querySelectorAll("button")].find((b) => b.textContent === "Sign in")!.parentElement!;
    assert.equal(main.querySelector("p.text-red-400")?.textContent, line, `${code}: under the main button`);
    await act(async () => m.root.unmount());
  }
});

test("restart: a fresh load of the same refused URL says it again; a load without ?error says nothing", async () => {
  const first = await mountAt("?error=signups_disabled");
  await act(async () => first.root.unmount());
  const again = await mountAt("?error=signups_disabled");
  assert.deepEqual(again.red(), ["New accounts are paused on this site right now."]);
  await act(async () => again.root.unmount());
  const clean = await mountAt("");
  assert.deepEqual(clean.red(), []);
  await act(async () => clean.root.unmount());
});

test("retry: pressing Sign in again clears the old sentence; a failed retry shows only its own line", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response("{}", { status: 503 }))) as typeof fetch;
  try {
    const m = await mountAt("?error=signups_disabled");
    assert.deepEqual(m.red(), ["New accounts are paused on this site right now."], "the refusal is said first");
    const button = [...m.container.querySelectorAll("button")].find((b) => b.textContent === "Sign in");
    assert.ok(button, "the main Sign in button");
    await act(async () => { button.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const said = m.red();
    assert.equal(said.length, 1, `one line, not two: ${JSON.stringify(said)}`);
    assert.doesNotMatch(said[0] ?? "", /New accounts are paused/);
    await act(async () => m.root.unmount());
  } finally {
    globalThis.fetch = realFetch;
  }
});

// An outside server's fault comes back as a 4xx JSON body (a 502's body is replaced by the proxy's
// own page), and the box says what went wrong in its own words, not "try again".
test("another server's discovery refusals show the page's own line for each code", async () => {
  const realFetch = globalThis.fetch;
  const cases: Array<[string, string]> = [
    ["oidc_invalid", "Unsupported sign-in setup."],
    ["oidc_discovery_failed", "Server sign-in unavailable."],
    ["no_homeserver_url", "No homeserver published."],
    ["well_known_unreachable", "Couldn't reach that Matrix server."],
  ];
  try {
    for (const [code, line] of cases) {
      const asked: string[] = [];
      globalThis.fetch = ((url: string) => {
        asked.push(String(url));
        return Promise.resolve(new Response(JSON.stringify({ error: code }), { status: 422, headers: { "content-type": "application/json" } }));
      }) as typeof fetch;
      const m = await mountAt("", "on");
      const input = m.container.querySelector<HTMLInputElement>('input[placeholder="@you:matrix.org"]')!;
      const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setValue.call(input, "@casey:example.org");
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      const go = [...m.container.querySelectorAll("button")].find((b) => b.textContent === "Continue")!;
      await act(async () => { go.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      assert.deepEqual(asked, ["/api/auth/matrix-discover?mxid=%40casey%3Aexample.org"], code);
      assert.deepEqual(m.red(), [line], code);
      await act(async () => m.root.unmount());
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the refusal codes are the ones lib/lockdown.ts sends", () => {
  const form = stripComments(readFileSync(join(import.meta.dirname, "SignInForm.tsx"), "utf8"));
  assert.match(form, /import type \{ SignupDecision \} from "@\/app\/lib\/lockdown";/);
  assert.match(form, /Record<Extract<SignupDecision, \{ allowed: false \}>\["reason"\], string>/);
  assert.match(form, /\n\}\s*$/, "read to its end");
});
