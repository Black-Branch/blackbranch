// The account's settings for a device class (task 102, after the review): a PUT replaces the
// blob, but a blob that does not carry home_grid (a page from before the grid knows no such key)
// keeps the one stored, so an old page's save can never take a person's Home arrangement away.
// Source scan (the route imports the pool through @/lib/db); the SQL itself runs through the real
// driver in round8/task-102-logs/sql-probe.mjs on a throwaway database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../../../lib/testSource.ts";

const src = stripComments(readFileSync(join(import.meta.dirname, "route.ts"), "utf8"));

test("a PUT without home_grid keeps the stored home_grid; one with it replaces it", () => {
  assert.match(src, /DO UPDATE SET settings = EXCLUDED\.settings \|\| CASE WHEN EXCLUDED\.settings \? \$4 OR NOT user_settings\.settings \? \$4 THEN '\{\}'::jsonb ELSE jsonb_build_object\(\$4::text, user_settings\.settings -> \$4\) END/);
  assert.match(src, /\[matrixId, deviceClass, JSON\.stringify\(clean\), HOME_LAYOUT_LS\]/);
  assert.match(src, /import \{ HOME_LAYOUT_LS \} from "@\/app\/lib\/homeLayoutCookie"/);
  assert.match(src, /\}\s*$/); // END anchor
});
