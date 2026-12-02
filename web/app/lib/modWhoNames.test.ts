// The Bans list tells two accounts of one name apart (task 112, from task 111's builder): each row
// whose name another row shares carries its own account's tag; a name nobody shares stands alone.
// Run: node --test app/lib/modWhoNames.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as W from "./modWho.ts";

test("two accounts of one name: each row tells its account apart; a lone name stays as it is", () => {
  const distinctNames = (W as unknown as { distinctNames?: (rows: { id: string; name: string }[]) => Map<string, string> }).distinctNames;
  assert.ok(distinctNames, "distinctNames is missing");
  const m = distinctNames([{ id: "@marta:site.test", name: "Marten" }, { id: "@martb:site.test", name: "Marten" }, { id: "@solo:site.test", name: "Solo" }]);
  assert.equal(m.get("@marta:site.test"), "Marten · @marta");
  assert.equal(m.get("@martb:site.test"), "Marten · @martb");
  assert.equal(m.get("@solo:site.test"), "Solo");
  assert.notEqual(m.get("@marta:site.test"), m.get("@martb:site.test"));
});
