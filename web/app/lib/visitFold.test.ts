import { test } from "node:test";
import assert from "node:assert/strict";
import { foldForVisit, OPEN_HOME_EVENT, OPEN_LIVE_EVENT } from "./visitFold.ts";

test("W31 — offline desktop: fold the player, open Home, and leave the chat SHOWN (a first visit) or as the viewer left it", () => {
  assert.deepEqual(
    foldForVisit({ live: false, narrow: false, storedPlayerMode: "live", storedPanelMode: null }),
    { player: "fold", chat: null, openHome: true },
  );
  assert.deepEqual(
    foldForVisit({ live: false, narrow: false, storedPlayerMode: "live", storedPanelMode: "normal" }),
    { player: "fold", chat: null, openHome: true },
    "an unfolded chat is never folded by a visit",
  );
});

test("W31 — a community feed on at load unfolds the video to it; the chat stays as left", () => {
  assert.deepEqual(
    foldForVisit({ live: false, community: true, narrow: false, storedPlayerMode: "none", storedPanelMode: null }),
    { player: "unfold", chat: null, openHome: false },
  );
  assert.deepEqual(
    foldForVisit({ live: false, community: true, narrow: true, storedPlayerMode: "community", storedPanelMode: null }),
    { player: null, chat: null, openHome: false },
  );
});

test("offline, already folded from last visit: nothing to write, Home still opens", () => {
  assert.deepEqual(
    foldForVisit({ live: false, narrow: false, storedPlayerMode: "none", storedPanelMode: "chatFolded" }),
    { player: null, chat: null, openHome: true },
  );
});

test("a fold the site makes is off: a player left folded and playing last time never plays hidden on a visit", () => {
  // Offline: the site's fold, off.
  assert.deepEqual(
    foldForVisit({ live: false, narrow: false, storedPlayerMode: "folded", storedPanelMode: null }),
    { player: "fold", chat: null, openHome: true },
  );
  // Theatre / full on desktop leave the player alone, except a hidden one: off.
  assert.deepEqual(
    foldForVisit({ live: false, narrow: false, storedPlayerMode: "folded", storedPanelMode: "theatre" }),
    { player: "fold", chat: null, openHome: false },
  );
  // Live, a featured stream on, or a past stream's address: shown, as a stored "none" is.
  for (const a of [{ live: true }, { live: false, community: true }, { live: false, replay: true }]) {
    assert.equal(foldForVisit({ narrow: false, storedPlayerMode: "folded", storedPanelMode: null, ...a }).player, "unfold");
  }
});

test("theatre and full stand ENTIRELY on desktop — the dock is not mounted there, so folding the player would leave a bar over nothing", () => {
  for (const mode of ["theatre", "full"]) {
    assert.deepEqual(
      foldForVisit({ live: false, narrow: false, storedPlayerMode: null, storedPanelMode: mode }),
      { player: null, chat: null, openHome: false },
    );
  }
  // A phone ignores panelMode, so a stray stored theatre must not stop the phone's fold.
  assert.deepEqual(
    foldForVisit({ live: false, narrow: true, storedPlayerMode: null, storedPanelMode: "theatre" }),
    { player: "fold", chat: null, openHome: true },
  );
});

test("offline phone: fold the player, there is no chat to fold, open Home", () => {
  assert.deepEqual(
    foldForVisit({ live: false, narrow: true, storedPlayerMode: "radio", storedPanelMode: null }),
    { player: "fold", chat: null, openHome: true },
  );
});

test("live: unfold a folded player and a folded chat; never touch the open tab", () => {
  assert.deepEqual(
    foldForVisit({ live: true, narrow: false, storedPlayerMode: "none", storedPanelMode: "chatFolded" }),
    { player: "unfold", chat: "normal", openHome: false },
  );
  assert.deepEqual(
    foldForVisit({ live: true, narrow: false, storedPlayerMode: "live", storedPanelMode: null }),
    { player: null, chat: null, openHome: false },
  );
  assert.deepEqual(
    foldForVisit({ live: true, narrow: true, storedPlayerMode: "none", storedPanelMode: "chatFolded" }),
    { player: "unfold", chat: null, openHome: false },
    "a phone has no chat fold, and a stray stored chatFolded must not be touched from a phone",
  );
});

test("the event names are the ones the hosts listen for", () => {
  assert.equal(OPEN_HOME_EVENT, "bb:open-home");
  assert.equal(OPEN_LIVE_EVENT, "bb:open-live");
});

// Task 65: the server paints the visit's shape for a device with nothing stored, so nothing moves
// after the first paint. Its fold must be exactly what foldForVisit would leave on that device.
test("the first paint is the visit's own shape in every stream state — the visit rule has nothing left to change", async () => {
  const { firstPaintFor } = await import("./visitFold.ts");
  for (const live of [false, true]) for (const community of [false, true]) for (const playlist of [false, true]) for (const narrow of [false, true]) {
    const paint = firstPaintFor({ live, community: !live && community, playlist, offlineTab: "live" });
    const v = foldForVisit({ live, community: !live && community, narrow, storedPlayerMode: paint.playerMode, storedPanelMode: null });
    assert.equal(v.player, null, `live=${live} community=${community} playlist=${playlist} narrow=${narrow}: the visit rule refolds the painted player (${v.player})`);
  }
});

test("the first paint's tab is where the status poll's first answer goes: live → Live, anything featured → Featured, else the offline tab", async () => {
  const { firstPaintFor } = await import("./visitFold.ts");
  const { edgeTab } = await import("./playerSource.ts");
  const cases = [
    { live: true, community: false, playlist: false, want: { tab: "live", playerMode: null } },
    { live: false, community: true, playlist: false, want: { tab: "community", playerMode: null } },
    { live: false, community: true, playlist: true, want: { tab: "community", playerMode: null } },
    // A playlist alone: the Featured tab plays it, the player stays folded (the default k keeps).
    { live: false, community: false, playlist: true, want: { tab: "community", playerMode: "none" } },
    { live: false, community: false, playlist: false, want: { tab: "radio", playerMode: "none" } },
  ] as const;
  for (const c of cases) {
    const paint = firstPaintFor({ live: c.live, community: c.community, playlist: c.playlist, offlineTab: "radio" });
    assert.deepEqual(paint, c.want);
    // The poll's edge from "nothing on" lands on the same tab (or stays, when nothing is on).
    const edge = edgeTab({ live: false, primaryOn: false }, { live: c.live, primaryOn: c.live || c.community || c.playlist }, "radio");
    assert.equal(edge ?? "radio", paint.tab);
  }
});

test("the site's own last stream, offline with nothing featured: the first paint and the poll's edge both land on its Replay, folded", async () => {
  const { firstPaintFor } = await import("./visitFold.ts");
  const { edgeTab } = await import("./playerSource.ts");
  for (const playlist of [false, true]) {
    assert.deepEqual(firstPaintFor({ live: false, community: false, playlist, lastStream: true, offlineTab: "radio" }), { tab: "replay", playerMode: "none" });
    assert.equal(edgeTab({ live: false, primaryOn: false }, { live: false, primaryOn: true, lastStream: true }, "radio"), "replay");
  }
  // A featured streamer or the owner live still wins.
  assert.equal(firstPaintFor({ live: false, community: true, playlist: true, lastStream: true, offlineTab: "radio" }).tab, "community");
  assert.equal(firstPaintFor({ live: true, community: false, playlist: false, lastStream: true, offlineTab: "radio" }).tab, "live");
  assert.equal(edgeTab({ live: false, primaryOn: true }, { live: true, primaryOn: true, lastStream: true }, "radio"), "live");
});
