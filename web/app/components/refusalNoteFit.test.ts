// The composer note with a button (task 83 round 3): read on the pair at 390 and 1280 px, the
// words showed as a stub ("Twit…") or not at all and the button said a bare "Reconnect". Now:
//   • the button's own label names the platform ("Reconnect YouTube", "Follow on Kick"), so the
//     button alone is the whole message;
//   • the words before it show only as a WHOLE form that fits, or not at all — never a clipped stub;
//   • the label is never clipped: the emote button steps aside while an action note shows, and a
//     label that still does not fit is drawn smaller until it does.
//
// Run: node --test app/components/refusalNoteFit.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { pickNoteForm, actionLabelScale } from "../lib/refusalNoteFit.ts";

await import("../lib/testTsx.ts");
const { recordFailures, resetRefusals, useRefusalNote } = await import("../lib/platformRefusals.ts");
const { mountHook } = await import("../lib/testDom.ts");

test("the button names the platform: Reconnect <platform>, Follow on <platform>", async () => {
  for (const [platform, label] of [["twitch", "Twitch"], ["kick", "Kick"], ["youtube", "YouTube"]] as const) {
    resetRefusals();
    const v = await mountHook(() => useRefusalNote());
    await v.act(() => { recordFailures([{ platform, error: "needs_reconnect" }], 1_000); });
    assert.equal(v.current?.action?.label, `Reconnect ${label}`);
    await v.act(() => {
      resetRefusals();
      recordFailures([{ platform, error: "refused", reason: "followers-only", follow: { url: "https://example.org/c" } }], 2_000);
    });
    assert.equal(v.current?.action?.label, `Follow on ${label}`);
    await v.unmount();
  }
});

test("words: the longest form that fits WHOLE; with a button and nothing fitting, none (never a stub)", () => {
  assert.equal(pickNoteForm([300, 160, 90], 200, true), 1);
  assert.equal(pickNoteForm([300, 160, 90], 90, true), 2, "an exact fit is whole");
  assert.equal(pickNoteForm([300, 160, 90], 48, true), -1, "48 px (the 390 measure): no words, the button carries it");
  assert.equal(pickNoteForm([300, 160, 90], 2, true), -1, "2 px (the 1280 measure)");
  // Without a button the words are the only carrier: the shortest form is kept (and may truncate) as before.
  assert.equal(pickNoteForm([300, 160, 90], 48, false), 2);
});

test("the label: drawn at its size when it fits; smaller, never clipped, when it does not", () => {
  assert.equal(actionLabelScale(152, 200), 1);
  assert.equal(actionLabelScale(167, 167), 1);
  const s = actionLabelScale(167, 131);
  assert.ok(s < 1 && 167 * s <= 131, `scaled to fit (${s})`);
  // Nothing measured (jsdom, a hidden field): leave it alone.
  assert.equal(actionLabelScale(0, 0), 1);
  assert.equal(actionLabelScale(167, 0), 1);
});
