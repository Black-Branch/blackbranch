// Whether the go-live announcement's everyday controls (the Stream tab's Announcement card) can do
// anything yet. Pure: judged from the Doctor's facts and the Doctor's own verdict on them.

type Status = "ok" | "warn" | "fail" | "grey";

/** False while the setup is not done (the module off, no room, no token, a token that does not work,
 *  the account not in the room or unable to post there): the card then shows one line and the way to
 *  the setup. A red verdict the PING alone causes (the seat may post but not notify everyone) is not
 *  a setup gap: the ping switch is on that card, and turning it off is one way to clear it. */
export function everydayReady(facts: Record<string, unknown>, status: Status): boolean {
  if (facts.on !== true) return false;
  if (status !== "fail") return true;
  const { power, postLevel, notifyLevel } = facts;
  return facts.ping === true && typeof power === "number" && typeof postLevel === "number" && typeof notifyLevel === "number"
    && power >= postLevel && power < notifyLevel;
}
