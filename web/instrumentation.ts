// Next.js runtime instrumentation. Runs once when the server starts.
// Hosts the process-lifetime singletons (Node runtime only — they touch the pg
// pool, which can't load on the edge runtime): the hourly gift-subscription
// expiry sweep, the Twitch automod EventSub client, and the blocklist override
// refresher.
//
// Anything started here is INVISIBLE to a dead-code scan scoped to `app/` —
// these are dynamic imports from the project root, so the whole layer reads as
// "exported but never referenced". Do not delete on that evidence alone.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // FIRST, before anything else boots: every request from here on carries its socket address,
    // written by the server, for the per-address rate limits (rateLimit.ts ipKey, ipKeyPeer.ts).
    const { installPeerStamp } = await import("@/app/lib/ipKeyPeer");
    installPeerStamp();
    // Next's stop waits for every socket that was busy at the signal, and the tunnel keeps reusing
    // one — so a stop under load never finished and systemd killed the site at 90 s (O01). From the
    // signal on, each response closes its connection; anything still open is let go at a deadline.
    const { installStopDrain } = await import("@/app/lib/stopDrain");
    installStopDrain();
    // The install values FIRST: the site's name, origins, Matrix client and the rest are read from
    // this process's environment here, once, before any module that shows them runs —
    // app/lib/installValues.ts says why nothing is built in. A required one missing or a
    // malformed one is fatal.
    // There is no "built for another install" check, and that is not an omission: nothing is
    // inlined at build, so there is nothing for the environment to disagree with.
    const { publishInstallValues } = await import("@/app/lib/installValuesServer");
    const installProblems = publishInstallValues();
    if (installProblems.length) {
      for (const p of installProblems) console.error(`[boot] FATAL: ${p}`);
      process.exit(1);
    }
    // Boot-time check: STREAM_API_URL has no default (streamApi.ts), so a
    // server started without it would serve pages while every chat send,
    // sticker and celebration failed. Refuse to start instead — loudly.
    // An EXIT, not a throw: a throw here makes Next log "Failed to prepare
    // server" and keep the process alive — a unit systemd reports as active
    // while it serves nothing. Only an exit is a failed unit.
    const { streamApiBase } = await import("@/app/lib/streamApi");
    try {
      streamApiBase();
    } catch (e) {
      console.error(`[boot] FATAL: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
    // The instance settings layer: the first load of the stored layer.
    const { startInstanceConfig } = await import("@/app/lib/instanceConfigServer");
    await startInstanceConfig();
    // F-AUTHURL: next-auth's own URL from the site's one origin when the env names none (it reads
    // process.env per request, so setting it here, before the first request, covers every route).
    const { applyAuthUrl } = await import("@/app/lib/authUrl");
    const authSource = applyAuthUrl(process.env);
    console.log(`[boot] sign-in URL ${process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "(none)"} (from ${authSource === "env" ? "the env" : authSource})`);
    // The legal page's operator values are the operator's to supply (identity sweep): say which
    // are missing, once. Not fatal — the page shows a "not set" marker for each.
    const { legalMissing } = await import("@/app/lib/legal");
    const missing = legalMissing();
    if (missing.length) console.warn(`[boot] legal page: ${missing.join(", ")} not set — /legal and /about show "not set" in their place`);
    // The product's store for a fresh install: fills only what is missing — on an install that has
    // its prices it runs two SELECTs and writes nothing. Never fatal: a store that cannot price
    // answers 503 price_unavailable, which is loud on its own.
    const { storePricing } = await import("@/app/lib/storePricingServer");
    storePricing.seedIfEmpty()
      .then((r) => { if (r.e || r.items) console.log(`[store-prices] fresh install: seeded ${r.items} product item(s)${r.e ? " and E" : ""}`); })
      .catch((e) => console.error(`[store-prices] seed check failed: ${e instanceof Error ? e.message : String(e)}`));
    const { startGiftExpirySweep } = await import("@/app/lib/giftServer");
    startGiftExpirySweep();
    // A YouTube ban made while the stream was off waits for the next stream's live chat
    // (platformMod/youtubeWaiting.ts): database reads only, until a stream runs and a ban waits.
    const { startYouTubeWaitingSweep } = await import("@/app/lib/platformMod/youtubeWaiting");
    startYouTubeWaitingSweep();
    // The money hold's replay (moneyHold.ts, task 79): the Stripe and PayPal events the webhooks kept
    // while an update had the front door closed, applied through each route's own post-verification
    // path once the door is open. Nothing at all on an install with no door folder.
    const { startMoneyReplay } = await import("@/app/lib/moneyHold");
    const { applyStripeEvent } = await import("@/app/lib/stripeWebhookApply");
    const { applyPaypalEvent } = await import("@/app/lib/paypalWebhookApply");
    startMoneyReplay({
      stripe: ({ raw }) => applyStripeEvent(JSON.parse(String(raw))),
      paypal: ({ raw }) => applyPaypalEvent(JSON.parse(String(raw))),
    });
    // A recorded payment's support-ledger credit is owed until stream-api takes it (ledgerCredits.ts,
    // task 96): at start and every two minutes, send again what a dead process or an outage left.
    const { startLedgerCreditSweep } = await import("@/app/lib/ledgerCredits");
    startLedgerCreditSweep();
    // "Delete my account": a Matrix account the erase could not deactivate at the time is retried
    // at boot and hourly until it lands; the Doctor counts what still waits (matrixEraseRetry.ts).
    const { startMatrixEraseRetry } = await import("@/app/lib/matrixEraseRetry");
    startMatrixEraseRetry();
    // The go-live announcements (announce/announceServer.ts): a 15 s poll of stream-api's go-live
    // events and the post queue. It does nothing while the module is off.
    const { startAnnouncer } = await import("@/app/lib/announce/announceServer");
    startAnnouncer();
    // Notifications on people's devices (push/pushServer.ts): a 15 s poll of the go-live events,
    // the posted announcements and the send queue. It does nothing while the module is off.
    const { startPush } = await import("@/app/lib/push/pushServer");
    startPush();
    // PayPal subscriptions (S3): every 6 h, re-read the records whose access runs out soon, so a
    // CANCELLED/EXPIRED webhook lost for good cannot leave access open.
    const { startPaypalRecheck } = await import("@/app/lib/subscriptions/paypal");
    startPaypalRecheck();
    // Patreon: the webhook inbox's drain, the daily membership sweep (subscriptions/patreon.ts).
    const { startPatreon } = await import("@/app/lib/subscriptions/patreon");
    startPatreon();
    // Twitch, Kick and YouTube subscriptions through linked accounts, while one of their levels counts
    // as a tier (subscriptions/platformSubs.ts).
    const { startPlatformSubs } = await import("@/app/lib/subscriptions/platformSubs");
    await startPlatformSubs();
    const { startAutomodEventSub } = await import("@/app/lib/automodEventSub");
    startAutomodEventSub();
    // Keeps the mod-curated blocklist re-grades (migrate-v87) current in this
    // process. Until its first successful load the SHIPPED list is in force,
    // which is the strict end — a filter that fails open is the bad outcome.
    const { startBlocklistOverrideRefresh } = await import("@/app/lib/blocklistOverrides");
    startBlocklistOverrideRefresh();
    // The lockdown's signups lever closes homeserver sign-up on a bundle install; this puts it back
    // when a lever lifts by its expiry or at the end of the stream (lockdownRegistration.ts).
    const { startLockdownRegistrationSync } = await import("@/app/lib/lockdownRegistration");
    startLockdownRegistrationSync();
    // Error reports go after their retention (the legal page says so) even on a quiet install,
    // whose reports never reach the route's every-50th prune: once a day, from a minute after boot.
    const { startClientErrorPrune } = await import("@/app/lib/clientErrorPrune");
    startClientErrorPrune();
    // The community slot: which community streamers are live, read in the background from boot and
    // every 3 min; the status loader, the chat send and the heartbeat read it from memory.
    const { startCommunityRefresher } = await import("@/app/lib/communityLive");
    startCommunityRefresher();
    // The forum mirror (forumMirror/mirrorServer.ts): a 10 s pass that reads one row and stops
    // while the mirror is off, which it is until an admin pairs a forum and switches it on.
    const { startForumMirror } = await import("@/app/lib/forumMirror/mirrorServer");
    startForumMirror();
  }
}
