import { test } from "node:test";
import assert from "node:assert/strict";
import { movedElements, movedRoots, pressDepth, propKind } from "./jitter-meter-lib.mjs";

// Made-up frames: [x, y, w, h] per element, in the order the page listed them.
// 0 = a bar row, 1 = the hovered circle (in the row), 2 = its neighbour (in the row), 3 = the title.
const still = [[0, 0, 300, 28], [200, 0, 28, 28], [234, 0, 28, 28], [0, 0, 190, 28]];

test("a hover that grows a circle in the flow names what it pushed: the title and the neighbour", () => {
  const frames = [still, [[0, 0, 300, 28], [190, 0, 38, 28], [236, 0, 28, 28], [0, 0, 180, 28]], [[0, 0, 300, 28], [180, 0, 48, 28], [238, 0, 28, 28], [0, 0, 170, 28]]];
  const moved = movedElements(frames, new Set([1]));
  assert.deepEqual([...moved.keys()], [2, 3], "the hovered circle itself is not reported; the row did not move");
  assert.deepEqual(moved.get(3), { frames: 2, maxDelta: 20 });
});

test("a hover drawn over the bar moves nothing", () => {
  assert.equal(movedElements([still, still, still], new Set([1])).size, 0);
});

test("a sub-pixel wobble below the threshold is not a move; above it is", () => {
  const wobble = still.map((b) => b.map((v) => v + 0.04));
  assert.equal(movedElements([still, wobble], new Set()).size, 0);
  const shift = still.map((b, i) => (i === 3 ? [b[0] + 0.5, b[1], b[2], b[3]] : b));
  assert.deepEqual([...movedElements([still, shift], new Set()).keys()], [3]);
});

test("an element that leaves the page mid-run is not counted as moved", () => {
  const gone = [still[0], still[1], null, still[3]];
  assert.equal(movedElements([still, gone], new Set()).size, 0);
});

test("the report names the outermost moved element, not every child it carried", () => {
  // 0 contains 1 and 2; 3 is a sibling of 0. 0, 1 and 2 moved; 3 did not.
  const moved = new Map([[0, {}], [1, {}], [2, {}]]);
  assert.deepEqual(movedRoots(moved, [-1, 0, 0, -1]), [0]);
});

test("press depth: the narrowest frame against the rest width, so a click and a hold compare", () => {
  assert.equal(pressDepth([28, 25.76, 25.76, 27, 28]), 0.92);
  assert.equal(pressDepth([28, 27.6, 28]), 0.986);
  assert.equal(pressDepth([]), 1);
});

test("layout properties are told from paint and compositor ones", () => {
  for (const p of ["max-width", "width", "height", "grid-template-rows", "padding-left", "margin", "flex-basis", "top"]) assert.equal(propKind(p), "layout", p);
  for (const p of ["scale", "transform", "opacity", "clip-path", "background-color", "filter", "translate"]) assert.equal(propKind(p), null, p);
  assert.equal(propKind("--replay-band-h"), "variable");
});
