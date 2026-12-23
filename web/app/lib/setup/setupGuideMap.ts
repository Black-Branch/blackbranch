// Pure: the Admin Panel place each setup list is shown on.

/** Where each setup list (config/modules.mjs `setup`, config/setup-core.mjs) is shown as a guide
 *  above its keys' cards — the setup pages' words and the panel's are one list.
 *  `list` is `module:<id>` or `core:<id>`; `at` is the place's id (adminLayout.ts PLACES);
 *  adminLayout.test.ts holds every list here once and every step's fields in a card of that place.
 *  `place` is the place in words, as the Doctor names it (doctorSkipped.ts); doctorSetup.test.ts
 *  holds each to the rail. */
export const SETUP_GUIDES: readonly { at: string; list: string; place: string }[] = [
  { at: "obs", list: "module:obs", place: "Stream → Alerts and TTS control" },
  { at: "player", list: "module:captions", place: "Stream → Player" },
  { at: "payments-stripe", list: "module:stripe", place: "Payments → Stripe" },
  { at: "payments-paypal", list: "module:paypal", place: "Payments → PayPal" },
  { at: "payments-services", list: "core:donations", place: "Payments → Ko-fi, Patreon, Streamlabs" },
  { at: "youtube", list: "module:youtube", place: "Platforms → YouTube" },
  { at: "twitch", list: "core:twitch", place: "Platforms → Twitch" },
  { at: "kick", list: "core:kick", place: "Platforms → Kick" },
  { at: "streamplace", list: "core:streamplace", place: "Platforms → Streamplace" },
  { at: "peertube", list: "module:peertube", place: "Platforms → PeerTube" },
  { at: "chat", list: "core:gifs", place: "Site → Chat" },
  { at: "voice", list: "core:voice", place: "Stream → Voice for alerts" },
  { at: "announcements", list: "module:announce", place: "Announcements → Going live and devices" },
  // Shown inside the page's own bot step (DiscordBotStep), not above key cards: the page has none.
  { at: "discord", list: "core:discord", place: "Community → Discord" },
];
