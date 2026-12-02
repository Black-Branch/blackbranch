// The card's moderation row: who sees it, the two-step confirm, the Discord
// warning, and an honest summary after a partial failure.
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/memberCardActions.render.test.ts

import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "./testDom.ts";
import { installResizeObserverStub } from "./testTsx.ts";

installResizeObserverStub();
const { MemberCard } = await import("@/app/components/MemberCard");
const { createRoot } = await import("react-dom/client");

// The card makes THREE different fetches on mount/action — /api/me (through
// useSiteMod), /api/presence (through usePresence), and /api/mod/ban (the
// site-ban path) — each needing a different body shape. testDom.ts's
// serveJson serves one blanket body to every URL, which is wrong here: fed a
// single body, /api/presence's consumer reads `dir.users[id]` off a body
// shaped for a different route and throws inside a hook's swallowed .catch,
// so the suite would silently run against a directory that never loaded.
// Route on the URL instead.
//
// Node's global Response, never dom.window.Response — jsdom implements no
// fetch/Response, so `new undefined(...)` throws INSIDE the promise chain,
// where a hook's `.catch(() => {})` swallows it (same trap testDom.ts's own
// header documents for serveJson).
function serveRoutes(routes: Record<string, unknown>, onCall?: (url: string, init?: RequestInit) => void) {
  (globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
    onCall?.(String(url), init);
    const key = Object.keys(routes).find((k) => String(url).startsWith(k));
    return Promise.resolve(
      new Response(JSON.stringify(key ? routes[key] : {}), {
        status: 200, headers: { "content-type": "application/json" },
      })
    );
  };
}

function fakeMember(userId: string, powerLevel: number, membership = "join") {
  return {
    userId, powerLevel, membership,
    name: userId.slice(1).split(":")[0],
    rawDisplayName: userId.slice(1).split(":")[0],
    getMxcAvatarUrl: () => null,
    events: { member: { getContent: () => ({}) } },
  };
}

type Behaviour = Record<string, () => Promise<unknown>>;

function fakeRoom(members: Record<string, { pl: number; membership?: string }>, behaviour: Behaviour = {}) {
  const calls: string[] = [];
  const act_ = (roomId: string) => { calls.push(roomId); return (behaviour[roomId] ?? (async () => ({})))(); };
  const room = {
    roomId: "!general:example.tv",
    name: "general",
    getDMInviter: () => undefined,
    client: {
      getUser: () => null,
      getAccountData: () => undefined,
      kick: (r: string) => act_(r), ban: (r: string) => act_(r), unban: (r: string) => act_(r),
    },
    currentState: { hasSufficientPowerLevelFor: (_a: string, pl: number) => pl >= 50 },
    getMember: (id: string) =>
      members[id] === undefined ? null : fakeMember(id, members[id]!.pl, members[id]!.membership),
  };
  return { room, calls };
}

function buttonByText(re: RegExp): HTMLButtonElement | null {
  const all = [...dom.window.document.querySelectorAll("button")] as HTMLButtonElement[];
  return all.find((b) => re.test(b.textContent ?? "")) ?? null;
}

async function renderCard(opts: {
  target: ReturnType<typeof fakeMember>;
  room: unknown;
  scope: unknown[];
  isMod?: boolean;
  onFetch?: (url: string, init?: RequestInit) => void;
  /** What /api/mod/ban answers (GET and POST alike). */
  ban?: unknown;
}) {
  resetStorage();
  serveRoutes(
    {
      "/api/me": { signedIn: true, isMod: opts.isMod ?? true },
      "/api/presence": { counts: { onSite: 0, inCommunity: 0 }, users: {} },
      "/api/mod/ban": opts.ban ?? { ok: true },
    },
    opts.onFetch
  );
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(MemberCard, {
        member: opts.target, room: opts.room, x: 10, y: 10, side: "left", color: "#fff",
        canMessage: false, onMessage: () => {}, onClose: () => {},
        scopeRooms: opts.scope, myUserId: "@mod:example.tv",
      } as never)
    );
  });
  return { root, cleanup: () => act(async () => root.unmount()) };
}

test("a viewer without power sees no Kick and no Ban", async () => {
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 0 }, "@cleo:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({ target: fakeMember("@cleo:example.tv", 0), room, scope: [room] });
  assert.equal(buttonByText(/Kick/), null);
  assert.equal(buttonByText(/Ban/), null);
  await cleanup();
});

test("a moderator sees Kick and Ban", async () => {
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@cleo:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({ target: fakeMember("@cleo:example.tv", 0), room, scope: [room] });
  assert.ok(buttonByText(/^Kick$/));
  assert.ok(buttonByText(/^Ban$/));
  await cleanup();
});

test("a direct conversation offers no Kick, Ban or Unban, even to someone with power in it (client polish Task 11, ruling 2)", async () => {
  // Both members of a DM hold power 100: the same card from a DM row (the DM window, the Community
  // DM view) must not let either one throw the other out of the conversation.
  for (const how of ["filed in m.direct", "a DM invite"] as const) {
    const { room } = fakeRoom({ "@mod:example.tv": { pl: 100 }, "@cleo:example.tv": { pl: 100 }, "@gone:example.tv": { pl: 0, membership: "ban" } });
    const dm = Object.assign(room, { roomId: "!dm:example.tv" });
    if (how === "filed in m.direct") {
      Object.assign(dm.client, { getAccountData: () => ({ getContent: () => ({ "@cleo:example.tv": ["!dm:example.tv"] }) }) });
    } else {
      Object.assign(dm, { getDMInviter: () => "@cleo:example.tv" });
    }
    for (const target of [fakeMember("@cleo:example.tv", 100), fakeMember("@gone:example.tv", 0, "ban")]) {
      const { cleanup } = await renderCard({ target, room: dm, scope: [dm] });
      assert.ok(buttonByText(/^Kick$/) === null, `${how}: no Kick`);
      assert.ok(buttonByText(/^Ban$/) === null, `${how}: no Ban`);
      assert.ok(buttonByText(/^Unban$/) === null, `${how}: no Unban`);
      assert.ok(buttonByText(/^Copy user ID$/), "the card itself still renders");
      await cleanup();
    }
  }
  // The same power in a channel still moderates (the test above this one, with power 100).
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 100 }, "@cleo:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({ target: fakeMember("@cleo:example.tv", 0), room, scope: [room] });
  assert.ok(buttonByText(/^Kick$/) && buttonByText(/^Ban$/), "a channel keeps Kick and Ban");
  await cleanup();
});

test("the first press only asks; nothing is sent until the second, and the site ban actually fires", async () => {
  const { room, calls } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@cleo:example.tv": { pl: 0 } });
  const fetchCalls: { url: string; init?: RequestInit }[] = [];
  const { cleanup } = await renderCard({
    target: fakeMember("@cleo:example.tv", 0), room, scope: [room],
    onFetch: (url, init) => fetchCalls.push({ url, init }),
  });
  await act(async () => { buttonByText(/^Ban$/)!.click(); });
  assert.deepEqual(calls, []);
  // The confirm must disclose the reach — a non-ghost target's ban, pressed by
  // a site mod, also hits site.bans and fans out to Twitch/Kick/YouTube
  // (defect #1). Not "all platforms" — stream.place has no ban call, so
  // claiming every platform would itself overstate the reach.
  assert.ok(buttonByText(/Confirm ban from 1 channel, the site and platforms\?/));
  await act(async () => { buttonByText(/Confirm ban/)!.click(); });
  assert.deepEqual(calls, ["!general:example.tv"]);

  // Extra assertion (not in the brief): a site ban that silently never fires
  // is the failure most worth catching here — the Matrix side reads banned
  // while the person can still sign in and post from the website. Confirm
  // /api/mod/ban was actually called, with the target's Matrix id, and that
  // the card's own summary says so.
  const banCall = fetchCalls.find((c) => c.url.startsWith("/api/mod/ban"));
  assert.ok(banCall, "/api/mod/ban was called");
  assert.equal(banCall!.init?.method, "POST");
  assert.equal(JSON.parse(String(banCall!.init?.body)).targetId, "@cleo:example.tv");
  const text = dom.window.document.body.textContent ?? "";
  // Not "Site ban applied." (undersold the reach) and not "Site and platform
  // ban applied." either (claims a platform result fanOutBan's fire-and-forget
  // call never lets the card observe) — re-review defect #1.
  assert.match(text, /Site ban applied; platform bans sent\./);
  await cleanup();
});

test("after the site ban, the card says how each platform answered, and it stays (task 111)", async () => {
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@cleo:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({ target: fakeMember("@cleo:example.tv", 0), room, scope: [room] });
  serveRoutes({
    "/api/mod/platform-actions": { actions: [
      { id: 1, platform: "twitch", action: "ban", ok: true, status: 400, detail: "already_banned" },
      { id: 2, platform: "kick", action: "ban", ok: false, status: null, detail: "no_capable_token" },
      { id: 3, platform: "youtube", action: "ban", ok: false, status: null, detail: "waiting_for_stream" },
    ] },
    "/api/mod/ban": { ok: true, applied: true, batchId: "bm", platforms: ["twitch", "kick", "youtube"] },
    "/api/me": { isMod: true },
  });
  await act(async () => { buttonByText(/^Ban$/)!.click(); });
  await act(async () => { buttonByText(/Confirm ban/)!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const text = dom.window.document.body.textContent ?? "";
  assert.match(text, /Twitch: already banned there · Kick: could not \(missing scope\) · YouTube: waiting for the next stream/);
  await cleanup();
});

test("a banned member is offered Unban instead of Ban", async () => {
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@bad:example.tv": { pl: 0, membership: "ban" } });
  const { cleanup } = await renderCard({ target: fakeMember("@bad:example.tv", 0, "ban"), room, scope: [room] });
  assert.ok(buttonByText(/^Unban$/));
  assert.equal(buttonByText(/^Ban$/), null);
  await cleanup();
});

test("a Discord member is warned that this does nothing on Discord", async () => {
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@discord_1:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({
    target: fakeMember("@discord_1:example.tv", 0), room, scope: [room],
  });
  assert.match(dom.window.document.body.textContent ?? "", /not on Discord/i);
  await cleanup();
});

test("ghost_unlinked: a Discord member who belongs to no site account — the confirm claims no site/platform reach, and no site ban is asked", async () => {
  // The mod-only answer says this bridged account is nobody's (task 70 F1): the rooms only, and the
  // card does not send a site ban it knows would be refused.
  const posts: string[] = [];
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@discord_1:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({
    target: fakeMember("@discord_1:example.tv", 0), room, scope: [room], ban: { banned: false, linkedAccount: false },
    onFetch: (url, init) => { if (url.startsWith("/api/mod/ban") && init?.method) posts.push(init.method); },
  });
  await act(async () => { buttonByText(/^Ban$/)!.click(); });
  const confirm = buttonByText(/Confirm ban from 1 channel/);
  assert.ok(confirm);
  assert.equal(confirm!.textContent, "Confirm ban from 1 channel?");
  assert.equal(dom.window.document.querySelector("[data-ghost-linked]"), null);
  await act(async () => { confirm!.click(); });
  assert.deepEqual(posts, [], "a site ban was sent for an account that is nobody's");
  assert.match(dom.window.document.body.textContent ?? "", /they have no account here/);
  await cleanup();
});

test("ghost_linked: a Discord member who belongs to a site account — the card says so, and Ban says the person's site and platform ban before it is pressed", async () => {
  const posts: string[] = [];
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@discord_2:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({
    target: fakeMember("@discord_2:example.tv", 0), room, scope: [room], ban: { banned: false, linkedAccount: true, ok: true },
    onFetch: (url, init) => { if (url.startsWith("/api/mod/ban") && init?.method) posts.push(init.method); },
  });
  assert.ok(dom.window.document.querySelector("[data-ghost-linked]"), "the card does not say the account belongs to a site account");
  await act(async () => { buttonByText(/^Ban$/)!.click(); });
  const confirm = buttonByText(/Confirm ban from 1 channel/);
  assert.equal(confirm!.textContent,
    "Confirm ban from 1 channel? This Discord account belongs to a site account: that person is also banned on the site and the platforms.");
  await act(async () => { confirm!.click(); });
  assert.deepEqual(posts, ["POST"], "the person's site ban was not asked");
  await cleanup();
});

test("ghost_unknown: when the answer could not be had, every ghost's confirm states the conditional reach — never a bare room ban", async () => {
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@discord_3:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({ target: fakeMember("@discord_3:example.tv", 0), room, scope: [room], ban: { ok: true } });
  await act(async () => { buttonByText(/^Ban$/)!.click(); });
  assert.equal(buttonByText(/Confirm ban/)!.textContent,
    "Confirm ban from 1 channel? If this Discord account belongs to a site account, that person is also banned on the site and the platforms.");
  await cleanup();
});

test("ghost_linked_unban: Unban on a linked Discord member says the person's site ban is lifted too", async () => {
  const { room } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@discord_4:example.tv": { pl: 0, membership: "ban" } });
  const { cleanup } = await renderCard({
    target: fakeMember("@discord_4:example.tv", 0, "ban"), room, scope: [room], ban: { banned: true, linkedAccount: true, ok: true },
  });
  await act(async () => { buttonByText(/^Unban$/)!.click(); });
  assert.equal(buttonByText(/Confirm unban/)!.textContent,
    "Confirm unban in 1 channel? This Discord account belongs to a site account: that person's site ban is lifted too.");
  await cleanup();
});

test("a partial failure leaves the card open and names the channel that failed", async () => {
  const other = { roomId: "!politics:example.tv", name: "politics" };
  const { room } = fakeRoom(
    { "@mod:example.tv": { pl: 50 }, "@cleo:example.tv": { pl: 0 } },
    { "!politics:example.tv": () => Promise.reject(Object.assign(new Error("no"), { errcode: "M_FORBIDDEN" })) }
  );
  const { cleanup } = await renderCard({
    target: fakeMember("@cleo:example.tv", 0), room, scope: [room, other],
  });
  await act(async () => { buttonByText(/^Ban$/)!.click(); });
  await act(async () => { buttonByText(/Confirm ban/)!.click(); });
  const text = dom.window.document.body.textContent ?? "";
  assert.match(text, /Banned from 1 of 2 channels/);
  assert.match(text, /Failed: politics/);
  await cleanup();
});

test("a press elsewhere on the card resets an armed confirm (defect #9)", async () => {
  const { room, calls } = fakeRoom({ "@mod:example.tv": { pl: 50 }, "@cleo:example.tv": { pl: 0 } });
  const { cleanup } = await renderCard({ target: fakeMember("@cleo:example.tv", 0), room, scope: [room] });
  await act(async () => { buttonByText(/^Ban$/)!.click(); });
  assert.ok(buttonByText(/Confirm ban/), "Ban must be armed after the first press");
  await act(async () => { buttonByText(/^Copy user ID$/)!.click(); });
  assert.equal(buttonByText(/Confirm ban/), null, "pressing Copy user ID elsewhere must disarm it");
  assert.ok(buttonByText(/^Ban$/), "Ban must be back to its unarmed label");
  // And the disarmed button really is inert — nothing was sent by that press.
  assert.deepEqual(calls, []);
  await cleanup();
});
