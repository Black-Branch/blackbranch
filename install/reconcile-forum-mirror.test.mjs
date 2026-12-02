// The forum mirror (web app/lib/forumMirror/, the bridge's relay install/ooye/forum.js) makes NO room:
// it writes into the site's own forum room, and the only members it adds are the Discord bridge's
// accounts — a Discord person's bridge account, seated in the community's main space and then in
// the forum. These cases prove the community reconciler leaves all of that alone, on the shapes
// the mirror allows: a forum everyone can see and post in (mirrorAdmin.ts refuses any other), not
// linked in the bridge (the Discord page refuses to link the mirror's channel).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planAll, describe } from "./matrix/reconcile-core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = (f) => JSON.parse(readFileSync(path.join(here, "fixtures/community", f), "utf8"));
const u = (x) => `@${x}:example.test`;
const PUPPETS = [u("_ooye_casey"), u("_ooye_dee.two")];

/** The fixture community with #general made the mirrored forum, and the mirror's accounts in it. */
function mirrored({ bridge = true, room = "general" } = {}) {
  const desired = load("feed.json");
  const actual = load("actual.json");
  const row = desired.rooms.find((r) => r.name === room);
  row.kind = "forum";
  actual.rooms[row.matrixRoomId].forum = true;
  if (bridge) {
    desired.bridgeBots = [u("_ooye_bot")];
    desired.bridgeUserPatterns = ["@_ooye_.*:example\\.test"];
    desired.discordBot = u("_ooye_bot");
    actual.rooms["!hub:example.test"].members[u("_ooye_bot")] = "join";
    const hubPl = actual.rooms["!hub:example.test"].powerLevels;
    hubPl.users = { ...hubPl.users, [u("_ooye_bot")]: 100 };
  }
  for (const p of PUPPETS) {
    actual.rooms["!hub:example.test"].members[p] = "join";
    actual.rooms[row.matrixRoomId].members[p] = "join";
  }
  return { desired, actual, roomId: row.matrixRoomId };
}

const touching = (ops) => ops.filter((o) => PUPPETS.includes(o.userId) || JSON.stringify(o.content ?? {}).includes("_ooye_casey"));

test("reconciler_leaves_the_mirror_alone: the bridge's accounts in the main space and the mirrored forum get no op, in report or apply", () => {
  for (const bridge of [true, false]) {
    const { desired, actual, roomId } = mirrored({ bridge });
    for (const mode of ["report", "apply"]) {
      const plan = planAll(desired, actual, { mode });
      assert.deepEqual(touching(plan.ops).map(describe), [], `bridge listed: ${bridge}, ${mode}`);
      assert.deepEqual(plan.ops.filter((o) => o.roomId === roomId).map(describe), [], `nothing at all in the forum (${mode})`);
      assert.deepEqual(plan.drift.filter((x) => PUPPETS.includes(x.userId)), []);
    }
  }
});

test("reconciler_vacuity: the same accounts in a room only staff see ARE removed — which is why the mirror pairs only with a forum everyone can see", () => {
  const { desired, actual } = mirrored({ bridge: false, room: "staff" });
  const kicks = planAll(desired, actual, { mode: "apply" }).ops.filter((o) => o.op === "kick" && PUPPETS.includes(o.userId));
  assert.equal(kicks.length, PUPPETS.length, JSON.stringify(kicks.map(describe)));
});
