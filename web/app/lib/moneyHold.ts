// The site's money hold (task 79; the journal's rules and format: config/money-journal.mjs, this
// package's generated copy moneyJournal.generated.mjs). While an update has the front door closed
// — by an updater whose release replays (door/journal) — the Stripe and PayPal webhooks, AFTER their
// signature checks, keep the verified event on disk instead of writing anything (the donation row,
// the gift, the coins, the subscription's state, the support ledger through stream-api), and answer
// the provider ok only once it is there. The door's caddy rule lets exactly those two webhooks through
// to the site while it is up during the update (install/blackbranch render_caddy); every other
// request still gets "Updating".
//
// After the door opens, the replay (started in instrumentation.ts) applies each kept event through
// the route's own post-verification path (stripeWebhookApply.ts, paypalWebhookApply.ts), once: every
// recorder there is idempotent on the provider's ids (the session id, the capture id, the invoice's
// spendId in stream-api's ledger), the same property a provider's own redelivery relies on.
//
// Off unless the bundle sets BB_DOOR_DIR and BB_MONEY_JOURNAL_DIR (install/compose.yaml): the site
// Black Branch was cut from has neither, so nothing is ever held there.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { MONEY_JOURNAL } from "./moneyJournal.generated.mjs";

type Fields = Record<string, unknown>;
type Hold = {
  enabled: boolean;
  keep: (ingress: string, key: string, fields: Fields | (() => Fields)) => { id: string } | null;
  holding: () => boolean;
  register: (ingress: string, apply: (fields: Fields) => Promise<unknown>) => void;
  pass: () => Promise<unknown>;
  start: () => void;
  stop: () => Promise<void>;
};

// One hold per process: the route bundles and instrumentation may each load this module, and every
// piece of state that matters is on disk (the journal, the applied list), so two copies agree.
const g = globalThis as unknown as { __bbMoneyHold?: Hold };
function hold(): Hold {
  if (!g.__bbMoneyHold) g.__bbMoneyHold = MONEY_JOURNAL.createHold({ env: process.env, fs, path, crypto, writer: "web" }) as Hold;
  return g.__bbMoneyHold;
}

/** The personal fields a provider's event carries that NO money path here reads (moneyHold.test.ts
 *  scans every module the two webhooks' switches reach for each of them): removed from the event before
 *  it is kept, at any depth — the payer's e-mail, phone, postal and shipping addresses, Stripe's
 *  customer and billing details, PayPal's payer block. A PayPal person's `name` object (given name,
 *  surname) goes too; a `name` that is a string (a product's) stays.
 *  @test-only exported so moneyHold.test.ts can scan the money modules for a read of each field. */
export const PROVIDER_PERSONAL_FIELDS = ["customer_details", "customer_email", "customer_name", "customer_phone", "customer_address",
  "customer_shipping", "shipping", "shipping_details", "shipping_address", "billing_details", "receipt_email", "email", "email_address",
  "payer", "phone", "address"] as const;
const PERSONAL = new Set<string>(PROVIDER_PERSONAL_FIELDS);
function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strip);
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (PERSONAL.has(k)) continue;
    if (k === "name" && x && typeof x === "object" && ("given_name" in x || "surname" in x || "full_name" in x)) continue;
    out[k] = strip(x);
  }
  return out;
}
/** A verified event's bytes as they are kept: the same JSON without the personal fields. */
export function keptProviderEvent(raw: string): string {
  return JSON.stringify(strip(JSON.parse(raw)));
}

/** Keep one verified money event while the door is closed: null when nothing is held (apply it as
 *  always); the kept line once it is on disk (answer the provider ok); THROWS when the door is closed
 *  and the line could not be written (answer 503 — never ok for money a rollback could lose).
 *  `fields` is called only when the line is really kept: with the hold off (every install outside an
 *  update, and every install that is not a bundle) nothing of it runs. */
export function keepMoneyEvent(ingress: "stripe" | "paypal", key: string, fields: () => Fields): { id: string } | null {
  return hold().keep(ingress, key, fields);
}

/** Start the replay with each ingress's normal path (instrumentation.ts, once). */
export function startMoneyReplay(appliers: Record<"stripe" | "paypal", (fields: Fields) => Promise<unknown>>): void {
  const h = hold();
  for (const [ingress, apply] of Object.entries(appliers)) h.register(ingress, apply);
  h.start();
}
