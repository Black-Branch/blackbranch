import PlatformIcon from "@/app/components/PlatformIcon";

// The own card when signed out (the sign-in card, task 98 — a card of Home's layout like the
// others; HomeView draws its frame): the button on its title line, then the list, the marks of the
// platforms this install has set up under the integration line, and the About · Privacy links.
// It can be moved, resized and folded but never closed — signed out, a way to sign in is always on
// the page, and folded it keeps its button. Never "Your card" /
// "this could be you", never an explainer line, never the retired phrases (homeView.render.test.ts
// lists them — "Ad free" is false beside embedded players, "Private data" promised nothing
// checkable). The sign-up steps replace this column after sign-in.
//
// The marks come from the server (the Home body's `platforms`): a mark for a platform the install
// has not set up would promise an integration that is not there. No platform set up = no line.
const MARKS: { key: string; name: string }[] = [
  { key: "twitch", name: "Twitch" },
  { key: "youtube", name: "YouTube" },
  { key: "kick", name: "Kick" },
  { key: "streamplace", name: "Streamplace" },
  { key: "discord", name: "Discord" },
  { key: "patreon", name: "Patreon" },
  { key: "element", name: "Element" },
];

/** The marks drawn for these platforms — the one filter the card is drawn AND counted with
 *  (HomeView: a marks row only when there is a mark to draw). */
export function signInMarks(platforms: readonly string[] | null | undefined): { key: string; name: string }[] {
  return MARKS.filter((m) => platforms?.includes(m.key));
}

/** The sign-in card's title line: the button. It is what a folded sign-in card still shows. */
export function SignInButton() {
  return (
    <a
      href="/auth/signin"
      className="block text-center rounded-md bg-surface-3 hover:bg-surface-5 text-strong font-semibold px-3 py-2"
    >
      Sign in or create an account
    </a>
  );
}

/** The sign-in card's body: the list and the About · Privacy links (the card frame is Home's). */
export function SignInList({ platforms }: {
  /** The platforms this install has set up (PlatformIcon ids); null = the server did not say. */
  platforms: readonly string[] | null;
}) {
  const marks = signInMarks(platforms);
  return (
    // One fixed height at every page size (Home counts it, cardRows.ts signInRows): the first line
    // is held at two lines, the others at one; About · Privacy follows the list, and what the cell
    // has beyond that is the card's own room under it (never a band between the list and the links).
    <div className="flex-1 flex flex-col gap-3 pt-1">
      <ul className="text-sm text-secondary flex flex-col gap-1.5">
        <li className="line-clamp-2">End-to-end encrypted DMs and private channels</li>
        {marks.length > 0 && (
          <li data-home-marks>
            <span className="block truncate">Full cross-platform integration</span>
            <span className="mt-1 flex flex-wrap items-center gap-2 text-strong">
              {marks.map((m) => (
                <span key={m.key} title={m.name} className="inline-flex">
                  <PlatformIcon platform={m.key} size={16} />
                </span>
              ))}
            </span>
          </li>
        )}
        <li className="truncate">Fully customizable</li>
      </ul>
      <p className="text-xs text-muted">
        <a href="/about" className="hover:text-strong">About</a> · <a href="/legal" className="hover:text-strong">Privacy</a>
      </p>
    </div>
  );
}
