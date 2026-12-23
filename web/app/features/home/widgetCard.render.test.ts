// A Home card is a Card inside its grid item (Widget.tsx). The grid item keeps what is not look (its
// place, the pointer, the lift, the edit ring); the Card is the look, the SAME element in every
// state, so what a card's body holds survives a fold, an open and Edit layout. The signed-in own
// card wears the Card too (flush while open, its content edge to edge; compact folded and in Edit
// layout, where its title line and controls need the padding).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/home/widgetCard.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

const { createRoot } = await import("react-dom/client");
const { Widget } = await import("./widgets/Widget.tsx");
/** Widget's props; its body is passed as createElement's child. */
type WidgetProps = Parameters<typeof Widget>[0];

const places = ["1 / 1 / span 4 / span 1", "1 / 1 / span 4 / span 1", "1 / 1 / span 4 / span 1", "1 / 1 / span 4 / span 1"] as const;

/** A body with state of its own: a count a person raised. */
function Counter() {
  const [n, setN] = React.useState(0);
  return React.createElement("button", { type: "button", "data-count": n, onClick: () => setN((x) => x + 1) }, `count ${n}`);
}

type State = { folded: boolean; editing: boolean };

function mount(bare: boolean) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const noop = () => {};
  const render = (s: State) => act(() => root.render(React.createElement(Widget, {
    id: "me", title: bare ? null : "News", name: "News", places, bare, folded: s.folded,
    fold: s.editing ? undefined : { folded: s.folded, toggle: noop, name: "News" },
    edit: s.editing ? { controls: React.createElement("div", { "data-card-controls": "" }, "controls"), name: "News", onPointerDown: noop, onPointerMove: noop, onPointerUp: noop, onPointerCancel: noop } : undefined,
  } as WidgetProps, React.createElement(Counter))));
  const q = <T extends Element>(sel: string) => host.querySelector<T>(sel);
  return { host, render, q, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

for (const bare of [true, false]) {
  test(`${bare ? "the own card" : "a Home card"}: its body's state survives a fold, an open and Edit layout — the Card and the body are never remade`, () => {
    const m = mount(bare);
    m.render({ folded: false, editing: false });
    const card = m.q("[data-widget] > .chrome-card")!;
    const body = m.q<HTMLElement>("[data-card-body]")!;
    assert.ok(card && body, "vacuity: the Card and the body are drawn");
    assert.equal(card.getAttribute("data-size"), bare ? "flush" : "compact", "open: flush for the own card, compact for the rest");
    act(() => { m.q<HTMLButtonElement>("[data-count]")!.click(); m.q<HTMLButtonElement>("[data-count]")!.click(); });
    assert.equal(m.q("[data-count]")!.getAttribute("data-count"), "2", "vacuity: the count went up");

    for (const s of [{ folded: true, editing: false }, { folded: false, editing: false }, { folded: false, editing: true }, { folded: false, editing: false }]) {
      m.render(s);
      assert.ok(m.q("[data-widget] > .chrome-card") === card, `${JSON.stringify(s)}: the same Card element`);
      assert.ok(m.q("[data-card-body]") === body, `${JSON.stringify(s)}: the same body element`);
      assert.equal(m.q("[data-count]")!.getAttribute("data-count"), "2", `${JSON.stringify(s)}: the body's state is kept`);
      assert.equal(body.hidden, s.folded, `${JSON.stringify(s)}: folded hides the body, open shows it`);
      assert.equal(card.getAttribute("data-size"), bare && !s.folded && !s.editing ? "flush" : "compact", `${JSON.stringify(s)}: the padding`);
      assert.equal(!!m.q("[data-card-controls]"), s.editing, `${JSON.stringify(s)}: the edit controls`);
    }
    m.unmount();
  });
}

test("the grid item keeps what is not look; the Card holds the corner controls and one column of title line and body", () => {
  const m = mount(false);
  m.render({ folded: false, editing: false });
  const item = m.q<HTMLElement>("[data-widget]")!;
  const card = item.querySelector(":scope > .chrome-card")!;
  assert.ok(card && item.children.length === 1, "the grid item holds the Card only");
  assert.match(item.getAttribute("style") ?? "", /--p1: 1 \/ 1 \/ span 4 \/ span 1/, "its place");
  assert.doesNotMatch(item.className, /\b(border|bg-|p-\d)/, "no edge, fill or padding of its own");
  assert.ok(card.hasAttribute("data-fill") && card.classList.contains("bb-card"), "the Card fills the cell and takes the Card colour");
  assert.ok(card.querySelector(":scope > [data-fold]"), "the fold arrow sits in the Card");
  const column = card.querySelector(":scope > div:not([data-fold])")!;
  assert.deepEqual([...column.children].map((c) => c.tagName === "H2" ? "title" : c.hasAttribute("data-card-body") ? "body" : c.tagName), ["title", "body"]);
  assert.match(column.className, /\bgap-2\b/, "title line and body 8 px apart");
  m.render({ folded: false, editing: true });
  assert.match(item.className, /ring-1/, "the edit ring is the grid item's");
  m.unmount();
});
