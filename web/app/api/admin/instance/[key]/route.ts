import { type NextRequest } from "next/server";
import { requireAdminMutation, writeInstanceValue, clearInstanceValue, refindDerivedIds, webLockRefusal } from "@/app/lib/instanceAdminServer";
import { instanceBool, reloadInstanceConfig } from "@/app/lib/instanceConfigServer";
import { requestRenderFor } from "@/app/lib/hostRequests";
import pool from "@/lib/db";
import { paymentConfirmParam, paymentSwitchClear, paymentSwitchOff, paymentSwitchRefusal } from "@/app/lib/paymentSwitch";
import { entitledCountFor } from "@/app/lib/subscriptions/entitlement";
import { tierSettingRefusal } from "@/app/lib/tierGuard";
import { afterSpotlightSave } from "@/app/lib/spotlightServer";
import { OWNER_KEYS } from "@/app/lib/announce/announceMe";
import { meRefusalFor } from "@/app/lib/announce/announceSnapshot";
import { announceAsEdit } from "@/app/lib/announce/announceServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PUT    /api/admin/instance/<key>  { value }  — store a value (a credential is encrypted by
//                                                stream-api, the one writer)
// DELETE /api/admin/instance/<key>             — back to the default (env still wins)
// A value the server's environment sets is locked: the writers refuse it (409, serverLock.ts says
// where); DELETE may still remove a stored value that the environment hides.
// ADMIN ONLY and SAME-ORIGIN ONLY, checked here. The answer is status, never the value.
// `updated_by` is the admin's own Matrix id — taken from the session, never from the body.
// A setting the host renders (federation, sign-up) also asks the bundle's host to re-render, so it
// applies without a trip to the server (hostRequests.ts). A channel's save also finds the platform
// id behind it (derivedIds.ts) and answers what it found in `found`.

export async function PUT(req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const name = decodeURIComponent((await params).key);
  // Posting as an admin's own account: what is said under their name is theirs to change.
  const notYours = OWNER_KEYS.has(name) ? await meRefusalFor(admin, "change") : null;
  if (notYours) return Response.json({ error: notYours }, { status: 403, headers: { "Cache-Control": "no-store" } });
  const body = (await req.json().catch(() => null)) as { value?: unknown; confirm?: unknown } | null;
  if (!body || !("value" in body)) return Response.json({ error: "value is required" }, { status: 400 });
  // Locked by web's own environment: refused before Post as or a payment switch does anything
  // first (the writer asks again, and stream-api asks its own and stream-ingest's).
  const lock = webLockRefusal(name);
  if (lock) return Response.json(lock.body, { status: lock.status, headers: { "Cache-Control": "no-store" } });
  // Post as: leaving "me" ends the kept session first; "me" itself only by Use my account.
  if (name === "announce.as") {
    const refused = await announceAsEdit(body.value, admin);
    if (refused) return Response.json(refused.body, { status: refused.status, headers: { "Cache-Control": "no-store" } });
  }
  // Switching a payment provider off ends its subscribers' perks while it keeps charging them:
  // refused until the request confirms the count the panel showed (paymentSwitch.ts).
  const off = paymentSwitchOff(name, body.value);
  if (off) {
    const refusal = paymentSwitchRefusal(off, await entitledCountFor(pool, off), body.confirm);
    if (refusal) return Response.json(refusal, { status: 409, headers: { "Cache-Control": "no-store" } });
  }
  // A tier somebody holds is not deleted, nor its price changed — the list's own or the Supporter
  // price it falls to (tierGuard.ts).
  const tierRefused = await tierSettingRefusal(pool, name, body.value);
  if (tierRefused) return Response.json({ error: tierRefused }, { status: 409, headers: { "Cache-Control": "no-store" } });
  const r = await writeInstanceValue(name, body.value, admin);
  if (r.status !== 200) return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
  await reloadInstanceConfig();
  await requestRenderFor(name);
  await afterSpotlightSave(name);
  // A channel (or the app keys that let the site ask) changed: the platform id behind it is found
  // again and saved, so the panel never asks anyone to type a numeric id.
  const found = await refindDerivedIds(name, admin);
  if (found.some((f) => f.ok)) await reloadInstanceConfig();
  const out = found.length && r.body && typeof r.body === "object" ? { ...(r.body as object), found } : r.body;
  return Response.json(out, { status: r.status, headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const name = decodeURIComponent((await params).key);
  const notYours = OWNER_KEYS.has(name) ? await meRefusalFor(admin, "change") : null;
  if (notYours) return Response.json({ error: notYours }, { status: 403, headers: { "Cache-Control": "no-store" } });
  // Clearing Post as is choosing its default, Me: only by Use my account.
  if (name === "announce.as") {
    const refused = await announceAsEdit(undefined, admin);
    if (refused) return Response.json(refused.body, { status: refused.status, headers: { "Cache-Control": "no-store" } });
  }
  // "Clear saved" on a payment switch that is on can switch it off (the default is off on a new
  // install): the same confirm as switching it off, the count carried as ?confirm=N.
  const off = paymentSwitchClear(name, instanceBool(name));
  if (off) {
    const refusal = paymentSwitchRefusal(off, await entitledCountFor(pool, off), paymentConfirmParam(req.nextUrl));
    if (refusal) return Response.json(refusal, { status: 409, headers: { "Cache-Control": "no-store" } });
  }
  const tierRefused = await tierSettingRefusal(pool, name, undefined);
  if (tierRefused) return Response.json({ error: tierRefused }, { status: 409, headers: { "Cache-Control": "no-store" } });
  const r = await clearInstanceValue(name, admin);
  if (r.status === 200) { await reloadInstanceConfig(); await requestRenderFor(name); await afterSpotlightSave(name); }
  return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
