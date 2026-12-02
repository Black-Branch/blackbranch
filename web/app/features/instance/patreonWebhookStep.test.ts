// The Patreon webhook step names every trigger the owner must tick (task 113c). stream-api counts a
// pledge from the delivery that says its charge is Paid (stream-api/patreon-pledges.js); a charge that
// clears after the pledge is made arrives only as `members:update`, so a webhook without it never
// counts that pledge. The six names are stream-api/webhooks.js PATREON_MEMBER_TRIGGERS (a web test reads
// only web's own files, so they are written here).
//
// Run: node --test --experimental-strip-types app/features/instance/patreonWebhookStep.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { SETUP_CORE } from "../../lib/instanceSchema.generated.mjs";

const TRIGGERS = ["members:create", "members:update", "members:delete", "members:pledge:create", "members:pledge:update", "members:pledge:delete"];

test("the Patreon webhook step names every members trigger, members:update among them", () => {
  const steps = (SETUP_CORE as { id: string; steps: { id: string; explain: string; paste: { label: string; value: string }[] }[] }[])
    .flatMap((c) => c.steps);
  const step = steps.find((s) => s.id === "patreon");
  assert.ok(step, "the Patreon webhook step exists");
  assert.deepEqual(step.paste.map((p) => p.value), ["{apiOrigin}/webhook/patreon"], "premise: it is the webhook step");
  const named = step.explain.match(/members:[a-z:]+[a-z]/g) ?? [];
  assert.deepEqual([...named].sort(), [...TRIGGERS].sort(), `the step names: ${step.explain}`);
});
