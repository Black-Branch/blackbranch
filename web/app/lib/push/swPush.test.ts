// The service worker's notification part, run for REAL (public/sw.js in a vm, as swPictureCache.test.ts
// does): every push shows a notification — a malformed or empty message too, with plain words;
// only text and paths on this site are taken from a message; a tap opens the site (an open window
// first); a replaced subscription is reported to the site. The browser itself: the look check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SRC = readFileSync(new URL("../../../public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://site.example";

type Shown = { title: string; options: Record<string, unknown> };

function boot(o: { windows?: string[]; showFails?: number } = {}) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const shown: Shown[] = [];
  const posts: { url: string; body: unknown }[] = [];
  const focused: string[] = [];
  const navigated: string[] = [];
  const opened: string[] = [];
  const messages: { url: string; data: unknown }[] = [];
  let fails = o.showFails ?? 0;
  const ctx = {
    self: {
      addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; },
      skipWaiting() {}, location: { origin: ORIGIN, hostname: "site.example" },
      registration: {
        showNotification: async (title: string, options: Record<string, unknown>) => {
          if (fails-- > 0) throw new TypeError("bad option");
          // Out of the vm's realm, so deepEqual compares values, not prototypes.
          shown.push({ title, options: JSON.parse(JSON.stringify(options)) as Record<string, unknown> });
        },
        getNotifications: async (f: { tag?: string }) => shown.filter((s) => s.options.tag === f.tag).map((s) => ({ data: s.options.data })),
        pushManager: { subscribe: async () => ({ endpoint: "https://push.example.test/new", toJSON: () => ({ endpoint: "https://push.example.test/new", keys: {} }) }) },
      },
      clients: {
        claim: async () => {},
        matchAll: async () => (o.windows ?? []).map((url) => ({
          url, focus: async () => { focused.push(url); }, navigate: async (to: string) => { navigated.push(to); },
          postMessage: (data: unknown) => { messages.push({ url, data: JSON.parse(JSON.stringify(data)) }); },
        })),
        openWindow: async (url: string) => { opened.push(url); },
      },
    },
    caches: { open: async () => ({}), keys: async () => [], delete: async () => true, match: async () => undefined },
    fetch: async (url: string, init: { body?: string }) => { posts.push({ url, body: init.body ? JSON.parse(init.body) : null }); return new Response(null, { status: 200 }); },
    Response, URL, Promise, Map, Set, JSON, Object, Array, Math, Date, setTimeout, TypeError,
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  async function fire(type: string, event: Record<string, unknown>) {
    const waits: Promise<unknown>[] = [];
    listeners[type]!({ ...event, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    await Promise.all(waits);
  }
  const push = (data: unknown) => fire("push", { data: data === undefined ? null : { json: () => (typeof data === "string" ? JSON.parse(data) : data) } });
  return { listeners, shown, posts, focused, navigated, opened, messages, fire, push };
}

test("a go-live message: its title, words, tag (a repeat replaces it) and the site's icon", async () => {
  const sw = boot();
  await sw.push({ title: "Casey's place", body: "Casey is live: News night", url: "/", tag: "golive-s1", icon: "/brand/icon-192.png" });
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0]!.title, "Casey's place");
  assert.equal(sw.shown[0]!.options.body, "Casey is live: News night");
  assert.equal(sw.shown[0]!.options.tag, "golive-s1");
  assert.equal(sw.shown[0]!.options.icon, "/brand/icon-192.png");
  assert.deepEqual(sw.shown[0]!.options.data, { url: "/" });
});

test("a message that cannot be read, an empty push, or a wrong shape: a plain notification all the same", async () => {
  const sw = boot();
  await sw.push("{not json");
  await sw.push(undefined);
  await sw.push([1, 2]);
  await sw.push({ title: 42, body: { x: 1 } });
  assert.equal(sw.shown.length, 4);
  for (const n of sw.shown) {
    assert.equal(n.title, "site.example");
    assert.equal(n.options.body, "Open the site to see what's new.");
    assert.deepEqual(n.options.data, { url: "/" });
  }
});

test("only a path on this site is ever opened or used as the icon", async () => {
  const sw = boot();
  for (const url of ["https://evil.example/x", "//evil.example/x", "javascript:alert(1)", "/\\evil.example"]) {
    await sw.push({ title: "t", body: "b", url, icon: url });
  }
  assert.equal(sw.shown.length, 4);
  for (const n of sw.shown) { assert.deepEqual(n.options.data, { url: "/" }); assert.equal(n.options.icon, undefined); }
});

test("a browser that refuses an option still shows the notification, plainly", async () => {
  const sw = boot({ showFails: 1 });
  await sw.push({ title: "Casey's place", body: "hello", url: "/", tag: "t", icon: "/brand/icon-192.png" });
  assert.equal(sw.shown.length, 1);
  assert.equal(sw.shown[0]!.options.icon, undefined);
});

test("a tap: an open window of the site is focused and sent to the page; none open → a new one", async () => {
  let closed = 0;
  const note = (url: unknown) => ({ notification: { data: { url }, close: () => { closed++; } } });
  const a = boot({ windows: ["https://other.example/", `${ORIGIN}/about`] });
  await a.fire("notificationclick", note("/"));
  assert.deepEqual(a.focused, [`${ORIGIN}/about`]);
  assert.deepEqual(a.navigated, [`${ORIGIN}/`]);
  assert.deepEqual(a.opened, []);
  const b = boot();
  await b.fire("notificationclick", note("https://evil.example/"));
  assert.deepEqual(b.opened, [`${ORIGIN}/`], "never anywhere but this site");
  assert.equal(closed, 2);
});

test("a replaced subscription is reported to the site as a renewal of the old one", async () => {
  const sw = boot();
  await sw.fire("pushsubscriptionchange", { oldSubscription: { endpoint: "https://push.example.test/old", options: { userVisibleOnly: true } }, newSubscription: null });
  assert.equal(sw.posts.length, 1);
  assert.equal(sw.posts[0]!.url, "/api/push");
  assert.deepEqual(sw.posts[0]!.body, { action: "renew", oldEndpoint: "https://push.example.test/old", subscription: { endpoint: "https://push.example.test/new", keys: {} } });
});

test("a room's messages: one notification per room that says how many wait; another room is its own", async () => {
  const sw = boot();
  const dm = { title: "Casey's place", body: "New message from Bo", url: "/community?room=!dm%3As", tag: "room-aaaa", room: "!dm:s" };
  await sw.push(dm);
  await sw.push(dm);
  await sw.push(dm);
  await sw.push({ ...dm, tag: "room-bbbb", room: "!other:s", body: "Bo mentioned you in General" });
  assert.deepEqual(sw.shown.map((n) => [n.options.tag, n.options.body]), [
    ["room-aaaa", "New message from Bo"], ["room-aaaa", "New message from Bo (2 new)"], ["room-aaaa", "New message from Bo (3 new)"],
    ["room-bbbb", "Bo mentioned you in General"],
  ]);
  assert.deepEqual(sw.shown[2]!.options.data, { url: "/community?room=!dm%3As", room: "!dm:s", count: 3 });
  await sw.push({ ...dm, tag: "room-cccc", room: "not a room id" });
  assert.deepEqual(sw.shown.at(-1)!.options.data, { url: "/community?room=!dm%3As" }, "an id that is not a room's is dropped");
});

test("a tap on a room's notification: the open window is told which room (it opens it in place); none open → the room's page", async () => {
  const note = { notification: { data: { url: "/community?room=!dm%3As", room: "!dm:s" }, close() {} } };
  const a = boot({ windows: [`${ORIGIN}/about`] });
  await a.fire("notificationclick", note);
  assert.deepEqual(a.focused, [`${ORIGIN}/about`]);
  assert.deepEqual(a.navigated, [], "no reload: the page opens the room itself");
  assert.deepEqual(a.messages, [{ url: `${ORIGIN}/about`, data: { type: "bb:open-room", room: "!dm:s", url: `${ORIGIN}/community?room=!dm%3As` } }]);
  const b = boot();
  await b.fire("notificationclick", note);
  assert.deepEqual(b.opened, [`${ORIGIN}/community?room=!dm%3As`]);
});

// The pop-out chat is its own installed app (app/lib/chatApp.ts). A tap that picked whichever
// window came first took the chat window to the site: navigate() moved it, and a room's message
// made its page leave /chat for /community (pushRoomBridge.ts). The chat window is never chosen.
const { CHAT_APP_SCOPE } = await import("../chatApp.ts");

test("a tap never takes the chat app's window to the site: a site window is chosen, else a new one", async () => {
  const chat = `${ORIGIN}${CHAT_APP_SCOPE}`;
  const go = { notification: { data: { url: "/" }, close() {} } };
  const room = { notification: { data: { url: "/community?room=!dm%3As", room: "!dm:s" }, close() {} } };
  const a = boot({ windows: [chat, `${ORIGIN}/community`] });
  await a.fire("notificationclick", go);
  assert.deepEqual(a.focused, [`${ORIGIN}/community`]);
  assert.deepEqual(a.navigated, [`${ORIGIN}/`]);
  const b = boot({ windows: [`${chat}?scale=2`] });
  await b.fire("notificationclick", room);
  assert.deepEqual([b.focused, b.navigated, b.messages], [[], [], []], "the chat window is left as it is");
  assert.deepEqual(b.opened, [`${ORIGIN}/community?room=!dm%3As`]);
});

test("RETRY: a second tap after the site window closed opens a new one; the chat window still untouched", async () => {
  const chat = `${ORIGIN}${CHAT_APP_SCOPE}`;
  const go = { notification: { data: { url: "/" }, close() {} } };
  const first = boot({ windows: [chat, `${ORIGIN}/`] });
  await first.fire("notificationclick", go);
  assert.deepEqual(first.focused, [`${ORIGIN}/`]);
  const again = boot({ windows: [chat] });
  await again.fire("notificationclick", go);
  assert.deepEqual([again.focused, again.opened], [[], [`${ORIGIN}/`]]);
});

test("RESTART: a fresh worker (an update, a browser restart) keeps the chat window out from its first tap", async () => {
  for (let i = 0; i < 2; i++) {
    const sw = boot({ windows: [`${ORIGIN}${CHAT_APP_SCOPE}`] });
    await sw.fire("notificationclick", { notification: { data: { url: "/" }, close() {} } });
    assert.deepEqual([sw.focused, sw.opened], [[], [`${ORIGIN}/`]]);
  }
});
