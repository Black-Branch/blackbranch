// The Stream info card's wiring, read from the source: the route checks for an admin before it
// reads or writes anything (the same gate as every Stream tab route), a POST writes only with an
// explicit list of platforms, the writer is reached only past that check, the chat's YouTube send
// latches a spent day, and the platform module calls the platforms over plain HTTP (no SDK).
// Run: node --test app/lib/streamInfoWiring.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";

/** indexOf that fails instead of answering -1, so an ordering assertion cannot pass vacuously. */
function at(src: string, needle: string): number {
  const i = src.indexOf(needle);
  assert.ok(i >= 0, `not found: ${needle}`);
  return i;
}

/** The file with comments stripped, after proving the read reached its LAST line. */
function read(rel: string): string {
  const raw = readFileSync(join(process.cwd(), rel), "utf8");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  const src = stripComments(raw);
  assert.ok(src.trimEnd().endsWith(last), `${rel}: the read lost the end of the file (vacuity anchor)`);
  return src;
}

test("GET: the admin check comes first and its refusal is returned before the read", () => {
  const src = read("app/api/admin/stream/info/route.ts");
  const get = src.slice(at(src, "export async function GET"), at(src, "export async function POST"));
  assert.ok(at(get, "const admin = await requireAdminResponse();") < at(get, "if (admin instanceof Response) return admin;"));
  assert.ok(at(get, "if (admin instanceof Response) return admin;") < at(get, "streamInfoView("));
});

test("POST: the admin + same-site check first; a write needs the send list; the cooldown before the writer", () => {
  const src = read("app/api/admin/stream/info/route.ts");
  const post = src.slice(at(src, "export async function POST"));
  const gate = at(post, "const admin = await requireAdminMutation(req);");
  const refuse = at(post, "if (admin instanceof Response) return admin;");
  assert.ok(gate < refuse && refuse < at(post, "req.formData()"));
  assert.match(post, /let picked: string\[\] \| null = null;/);
  assert.match(post, /if \(sendRaw !== null\) \{/);
  assert.ok(at(post, "sendCooldown.hit(admin)") < at(post, "streamInfoPlan(form, thumb, picked, admin)"));
});

test("the writer runs only with a list of platforms, after the plan is made", () => {
  const src = read("app/lib/streamInfoServer.ts");
  const fn = src.slice(at(src, "export async function streamInfoPlan"));
  assert.ok(at(fn, "if (!picked) return") < at(fn, "sendPlans(d, ch, plans, picked, thumb)"));
  assert.equal(src.split("sendPlans(").length - 1, 1, "one writer call");
  // The log line carries outcomes only.
  assert.match(fn, /console\.info\(`\[stream-info\] send \$\{results\.map\(\(r\) => `\$\{r\.key\}=\$\{r\.outcome\}`\)/);
});

test("the chat's YouTube send latches a spent day for the card, and changes nothing else", () => {
  const src = read("app/lib/platformChat.ts");
  const post = src.slice(at(src, "async function postYouTubeLine"), at(src, "async function sendStreamplace"));
  assert.ok(at(post, "const out = youtubeErrorOutcome(res.status, body);") < at(post, 'if (out.error === "unavailable" && out.reason === "quota") youtubeQuota.note();'));
  assert.equal(src.split("youtubeQuota.").length - 1, 1, "the latch is only noted, never read, on the chat path");
});

test("the platform module speaks plain HTTP and imports no provider SDK", () => {
  const src = read("app/lib/streamInfoPlatforms.ts");
  const imports = [...src.matchAll(/^import\b[^;]*? from "([^"]+)";$/gm)].map((m) => m[1]);
  // boundedBody: the reply-size cap (task 55); recordingChapters: the chapters write's one
  // description function (task 125). Both local — still no provider SDK.
  assert.deepEqual(imports, ["./streamInfo.ts", "./recordingChapters.ts", "./sendDelivery.ts", "./boundedBody.ts"]);
  assert.match(src, /export async function sendPlans/);
});
