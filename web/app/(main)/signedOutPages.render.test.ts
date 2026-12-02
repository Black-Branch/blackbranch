// Task 62 — signed out, the Admin Panel, the Mod Panel (and its chat history) and the old account
// settings address said nothing: each quietly showed the front page. Now a signed-out visitor reads
// "Sign in to see this" with the sign-in button — the same words for all four, and nothing about
// what is behind them. Signed IN without the role, the page still sends them home (it says nothing
// to someone who is not staff), and staff still get the panel.
// The real page modules are called; what they render around the gate is stubbed.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test "app/(main)/signedOutPages.render.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { readFileSync } from "node:fs";
import { React } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import { stripComments } from "../lib/testSource.ts";

process.env.SITE_NAME ??= "Test Site";
type World = { user: string | null; admin: boolean; mod: boolean };
const G = "globalThis.__so62";
const world: World = { user: null, admin: false, mod: false };
(globalThis as unknown as { __so62: World }).__so62 = world;

const STUBS: Record<string, string> = {
  "@/auth": `export async function auth() { return ${G}.user ? { user: { id: ${G}.user } } : null; }`,
  "@/app/lib/admin": `export async function requireAdmin() { return ${G}.admin ? ${G}.user : null; }
    export async function isModUser() { return ${G}.mod; }`,
  "next/navigation": `export function redirect(to) { const e = new Error("REDIRECT " + to); e.redirect = to; throw e; }
    export function notFound() { throw new Error("NOT_FOUND"); }`,
  "@/app/features/instance": `export const isAdminSection = (s) => s === "site"; export const isAddress = (s) => typeof s === "string" && /^[a-z]/.test(s);`,
  "@/app/features/moderation": `export const isModPlace = () => false;`,
  "./AdminPopout": `export default function AdminPopout() { return "ADMIN PANEL"; }`,
  "./[section]/AdminPopout": `export default function AdminPopout(p) { return "ADMIN PANEL at " + (p.at ?? "where it was left"); }`,
  "./ModPopout": `export default function ModPopout() { return "MOD PANEL"; }`,
  "./ChatHistoryPopout": `export default function ChatHistoryPopout() { return "CHAT HISTORY"; }`,
};
(nodeModule as unknown as {
  registerHooks: (h: { resolve: (s: string, c: unknown, n: (s: string, c: unknown) => unknown) => unknown }) => void;
}).registerHooks({
  resolve(specifier, context, next) {
    const body = STUBS[specifier];
    if (body) return { url: `data:text/javascript,${encodeURIComponent(body)}`, format: "module", shortCircuit: true };
    return next(specifier, context);
  },
});

const { renderToStaticMarkup } = await import("react-dom/server");
const pages = {
  "/admin/site": async () => (await import("./admin/[section]/page.tsx")).default({ params: Promise.resolve({ section: "site" }), searchParams: Promise.resolve({}) }),
  "/admin?at=backups": async () => (await import("./admin/page.tsx")).default({ searchParams: Promise.resolve({ at: "backups" }) }),
  "/mod": async () => (await import("./mod/page.tsx")).default({ searchParams: Promise.resolve({}) }),
  "/mod/chat": async () => (await import("./mod/chat/page.tsx")).default(),
  "/settings/accounts": async () => (await import("./settings/accounts/page.tsx")).default(),
};

/** What the visitor gets: the page's words, or where it sent them. */
async function visit(path: keyof typeof pages): Promise<{ html?: string; redirect?: string }> {
  try {
    const el = await pages[path]();
    return { html: renderToStaticMarkup(el as React.ReactElement) };
  } catch (e) {
    const to = (e as { redirect?: string }).redirect;
    if (to) return { redirect: to };
    throw e;
  }
}

test("signed out: every one of them says 'Sign in to see this', with the sign-in button and nothing else", async () => {
  Object.assign(world, { user: null, admin: false, mod: false });
  for (const path of Object.keys(pages) as (keyof typeof pages)[]) {
    const r = await visit(path);
    assert.ok(r.html, `${path} sent a signed-out visitor to ${r.redirect}`);
    assert.match(r.html, /<h1[^>]*>Sign in to see this<\/h1>/, path);
    assert.match(r.html, /href="\/auth\/signin"[^>]*>Sign in<\/a>/, path);
    assert.doesNotMatch(r.html, /ADMIN PANEL|MOD PANEL|CHAT HISTORY|Admin|Mod|moderat/i, `${path} says what is behind it`);
  }
});

test("signed in without the role: sent home, as before (a viewer is told nothing)", async () => {
  Object.assign(world, { user: "@fan:site.test", admin: false, mod: false });
  for (const path of ["/admin/site", "/admin?at=backups", "/mod", "/mod/chat", "/settings/accounts"] as const) {
    assert.deepEqual(await visit(path), { redirect: "/" }, path);
  }
});

test("staff still get their panels (and the old accounts address still goes home for everyone signed in)", async () => {
  Object.assign(world, { user: "@boss:site.test", admin: true, mod: true });
  assert.match((await visit("/admin/site")).html ?? "", /ADMIN PANEL/);
  assert.match((await visit("/mod")).html ?? "", /MOD PANEL/);
  assert.match((await visit("/mod/chat")).html ?? "", /CHAT HISTORY/);
  assert.deepEqual(await visit("/settings/accounts"), { redirect: "/" });
});

test("restart: the same visitor signing in afterwards gets the page, not the sign-in words", async () => {
  Object.assign(world, { user: null, admin: false, mod: false });
  assert.match((await visit("/mod")).html ?? "", /Sign in to see this/);
  Object.assign(world, { user: "@boss:site.test", admin: false, mod: true });
  assert.match((await visit("/mod")).html ?? "", /MOD PANEL/);
});

test("/admin holds the same gate and opens the address it names (or, naming none, where it was left)", async () => {
  Object.assign(world, { user: "@boss:site.test", admin: true, mod: false });
  assert.equal((await visit("/admin?at=backups")).html, "ADMIN PANEL at backups");
  const bare = await (await import("./admin/page.tsx")).default({ searchParams: Promise.resolve({}) });
  assert.equal(renderToStaticMarkup(bare as React.ReactElement), "ADMIN PANEL at where it was left");
  // A junk address is dropped at the door, never handed on.
  const junk = await (await import("./admin/page.tsx")).default({ searchParams: Promise.resolve({ at: "<b>" }) });
  assert.equal(renderToStaticMarkup(junk as React.ReactElement), "ADMIN PANEL at where it was left");
  const src = stripComments(readFileSync(new URL("./admin/page.tsx", import.meta.url), "utf8"));
  assert.match(src, /if \(!\(await isSignedIn\(\)\)\) return <SignInToSee \/>;\s*if \(!\(await requireAdmin\(\)\)\) redirect\("\/"\);/);
  assert.match(src, /return <AdminPopout at=\{isAddress\(at\) \? at : undefined\} \/>;\s*\}\s*$/, "read to the end");
});
