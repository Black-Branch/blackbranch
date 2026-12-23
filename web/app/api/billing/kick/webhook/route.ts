import { readBytesCapped } from "@/app/lib/boundedBody";
import { instanceState, instanceString } from "@/app/lib/instanceConfigServer";
import { createKickVerifier, readKickEvent } from "@/app/lib/subscriptions/kickSubs";
import { platformCountsNow } from "@/app/lib/subscriptions/platformSettings";
import { onKickSubscription } from "@/app/lib/subscriptions/platformSubs";

export const runtime = "nodejs";

/** A gift of a hundred subscriptions is a few tens of kilobytes. */
const BODY_MAX_BYTES = 256 * 1024;
const verify = createKickVerifier();

// POST /api/billing/kick/webhook — Kick's subscription events (channel.subscription.new, .renewal,
// .gifts), set as the Webhook URL of the streamer's Kick app. PUBLIC: nothing in a call is believed
// before Kick's own signature over it checks out (kickSubs.ts). A verified event of this site's own
// channel gives the linked people it names their tier (subscriptions/platformSubs.ts); nobody else is
// written or logged, and nothing is announced. A call sent again changes nothing.
export async function POST(req: Request) {
  // Just started and the settings are not read yet: whether Kick counts is not known. Kick has no list
  // to catch up from, so the event is asked for again, never waved off.
  if (!instanceState().loaded) return new Response("try again later", { status: 503, headers: { "Retry-After": "60" } });
  // Kick counts for nothing here: "not found" before anything is read.
  if (!platformCountsNow("kick")) return new Response("Not found", { status: 404 });

  const raw = await readBytesCapped(req, BODY_MAX_BYTES);
  if (!raw) return new Response("bad body", { status: 400 });
  const verdict = await verify(req.headers, raw);
  if (verdict === "unavailable") {
    console.warn("[kick-subs] Kick's public key could not be read — the event is asked for again");
    return new Response("try again later", { status: 503, headers: { "Retry-After": "120" } });
  }
  if (verdict !== "genuine") return new Response("bad signature", { status: 400 });

  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return new Response("bad body", { status: 400 }); }
  const event = readKickEvent(req.headers.get("kick-event-type") ?? "", body);
  // Not a subscription, or another channel's: Kick is thanked, nothing happens.
  if (!event || event.broadcasterId !== instanceString("platform.kick.userId")) return new Response("ok");
  try {
    await onKickSubscription(event);
  } catch (e) {
    // 500 so Kick sends it again.
    console.error("[kick-subs] event not applied: %s", e instanceof Error ? e.message : String(e));
    return new Response("handler error", { status: 500 });
  }
  return new Response("ok");
}
