// Task 62 — the full-page Community (where a DM or mention notification lands, /community).
//   1. Its side rail has one way back to the stream / front page. Only the full page: inside the
//      stream page's chat column (the Matrix tab, the /chat app) the stream is already beside it,
//      and a tap there must never take that window to the site.
//   2. Signed out on a phone it says "Sign in to join the community" — the line the computer layout
//      already shows — instead of an empty "Direct Messages" list.
// The REAL UnifiedLayout (MatrixView.tsx) is mounted; what it renders around it is replaced by
// stand-ins that expose the props it hands them (the matrixRailDefaults harness).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/community/communityPage.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const href = (...p: string[]) => pathToFileURL(path.join(WEB, ...p)).href;
const REACT = JSON.stringify(href("node_modules", "react", "index.js"));
const G = "globalThis.__mx62";
const h = `const h = React.createElement;`;

const STUBS: Record<string, string> = {
  "./SpacesRail": `import React from ${REACT}; ${h}
    export function SpacesRail(p) {
      return h("nav", { "data-stub": "rail", "data-home-href": p.homeHref ?? "" },
        h("button", { "data-rail": "home", onClick: p.onSelectHome }, "Home"));
    }`,
  "./ChannelColumn": `import React from ${REACT}; ${h}
    export function ChannelColumn(p) {
      return h("div", { "data-stub": "list", "data-mode": p.mode }, p.boot ?? h("p", null, "No direct messages yet"));
    }`,
  "./Timeline": `import React from ${REACT}; ${h}
    export function MatrixTimeline(p) { return h("div", { "data-stub": "timeline", "data-room": p.room.roomId }); }`,
  "./ForumView": `export function ForumView() { return null; }`,
  "./MemberList": `export function MemberList() { return null; }`,
  "./ThreadPanel": `export function ThreadPanel() { return null; }`,
  "./ThreadsListPanel": `export function ThreadsListPanel() { return null; }`,
  "./AddSpaceModal": `export function AddSpaceModal() { return null; }`,
  "./DmDraftPane": `export function DmDraftPane() { return null; }`,
  "@/app/components/AccountCard": `export default function AccountCard() { return null; }`,
  "@/app/features/moderation": `export function ModWindow() { return null; } export const isModPlace = () => false;`,
  "@/app/features/instance": `export function AdminWindow() { return null; } export const searchAdminPlaces = () => [];`,
  "./useCommunityBootstrap": `export function useCommunityBootstrap() { return { rooms: ${G}.rooms, invites: [] }; }`,
  "./useDmConversations": `export function useDmConversations() { return { all: [], list: [] }; }`,
  "@/app/lib/useModPowerSync": `export function useModPowerSync() {}`,
  "@/app/lib/siteBanSync": `export * from ${JSON.stringify(href("app", "lib", "siteBanSync.ts"))}; export function useSiteBanSync() {}`,
  "@/app/lib/useSiteMod": `export function useSiteMod() { return false; }`,
  "@/app/lib/useContainerWidth": `import React from ${REACT};
    export function useContainerWidth(pick) {
      const ref = React.useRef(null);
      const w = React.useSyncExternalStore((cb) => { ${G}.onWidth = cb; return () => {}; }, () => ${G}.width, () => 0);
      return [ref, pick(w)];
    }`,
  "@/app/lib/MatrixClientContext": `export * from ${JSON.stringify(href("app", "lib", "MatrixClientContext.tsx"))};
    export function useMatrixClient() { return ${G}.ctx; }
    export function useStartMatrixClient() {}`,
  "@/app/lib/matrixRooms": `export * from ${JSON.stringify(href("app", "lib", "matrixRooms.ts"))};
    export const getDmRoomIds = () => new Set();
    export const buildNav = () => ({});
    export const buildServers = () => ${G}.servers;
    export const serverChannels = (s) => s.channels;
    export const favouriteRooms = () => [];
    export const dmPartner = () => null;
    export const isForumRoom = () => false;
    export const findRoomByAlias = () => null;
    export const moderationSyncRooms = () => [];
    export const roomLabel = (r) => r.name;`,
};
const MATRIX_VIEW = href("app", "features", "community", "MatrixView.tsx");
type Hooks = { resolve(s: string, c: { parentURL?: string }, next: (s: string, c: unknown) => unknown): unknown };
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    const src = STUBS[specifier];
    if (src && (specifier.startsWith("@/") || context.parentURL === MATRIX_VIEW)) {
      return { url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true };
    }
    return next(specifier, context);
  },
});

installResizeObserverStub();

type World = { ctx: unknown; width: number; onWidth?: () => void; rooms: unknown[]; servers: unknown[] };
const SIGNED_IN = { client: { getUserId: () => "@me:site.test", getRooms: () => [], getRoom: () => null }, status: "ready", retry: () => {} };
const SIGNED_OUT = { client: null, status: "notoken", retry: () => {} };
const world: World = { ctx: SIGNED_IN, width: 0, rooms: [], servers: [] };
(globalThis as unknown as { __mx62: World }).__mx62 = world;

const { default: MatrixView } = await import("./MatrixView.tsx");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;
const flush = async () => { await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); }); };

async function mount(props: { layout: "expanded" } | { layout: "sidebar" }, width: number) {
  world.width = 0;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(MatrixView, props)); });
  await flush();
  world.width = width;
  await act(async () => { world.onWidth?.(); });
  await flush();
  return { host, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}
const SIGN_IN = "Sign in to join the community.";
const count = (host: Element, text: string) => (host.textContent ?? "").split(text).length - 1;

test("the full page's rail carries the way back to the front page; the chat column's does not", async () => {
  resetStorage();
  world.ctx = SIGNED_IN;
  const page = await mount({ layout: "expanded" }, 390);
  try {
    assert.equal(page.host.querySelector('[data-stub="rail"]')?.getAttribute("data-home-href"), "/");
  } finally { await page.unmount(); }
  // Inside the stream page (the Matrix tab) and the /chat app the rail has no such control: the
  // stream is already there, and the chat app's window must never be taken to the site.
  const column = await mount({ layout: "sidebar" }, 390);
  try {
    const rail = column.host.querySelector('[data-stub="rail"]');
    assert.ok(rail, "vacuity: the rail rendered in the chat column");
    assert.equal(rail.getAttribute("data-home-href"), "");
  } finally { await column.unmount(); }
});

test("signed out on a phone, the full page says sign in — not an empty Direct Messages list", async () => {
  resetStorage();
  world.ctx = SIGNED_OUT;
  const m = await mount({ layout: "expanded" }, 390);
  try {
    const list = m.host.querySelector('[data-stub="list"]');
    assert.ok(list, "the phone shows the directory");
    assert.ok(list.textContent?.includes(SIGN_IN), `the directory says: ${list.textContent}`);
    assert.ok(!list.textContent?.includes("No direct messages yet"));
    const a = list.querySelector('a[href="/auth/signin"]');
    assert.equal(a?.textContent, "Sign in");
    assert.equal(count(m.host, SIGN_IN), 1, "said once");
  } finally { await m.unmount(); }
});

test("signed out on a computer, the line is said once (the centre's), never a second copy in the list", async () => {
  resetStorage();
  world.ctx = SIGNED_OUT;
  const m = await mount({ layout: "expanded" }, 1300);
  try {
    assert.equal(count(m.host, SIGN_IN), 1);
    assert.ok(!m.host.querySelector('[data-stub="list"]')?.textContent?.includes(SIGN_IN), "the centre owns it on a computer");
  } finally { await m.unmount(); }
});

test("restart: signing in (a reload with a session) shows the list, not the sign-in line", async () => {
  resetStorage();
  world.ctx = SIGNED_OUT;
  const before = await mount({ layout: "expanded" }, 390);
  await before.unmount();
  world.ctx = SIGNED_IN;
  const after = await mount({ layout: "expanded" }, 390);
  try {
    assert.equal(count(after.host, SIGN_IN), 0);
    assert.ok(after.host.querySelector('[data-stub="list"]')?.textContent?.includes("No direct messages yet"));
  } finally { await after.unmount(); }
});
