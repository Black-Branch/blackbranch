// What a person's Linked accounts row says about their Discord look (prelinkCopy.ts discordLookLabel),
// from what holds for THEM (ADR 0158): "on" — their Discord lines wear their look now; "off" — their
// "Show my linked platforms" switch is off; "waiting" — the switch is on but the bridge has not met
// them yet (discordPuppets.ts OWN_PUPPET_KNOWN_SQL). Pure, client-safe: the panel recomputes it the
// moment the switch changes.
export function discordLookState(showLinks: boolean, puppetKnown: boolean): "on" | "off" | "waiting" {
  if (!showLinks) return "off";
  return puppetKnown ? "on" : "waiting";
}
