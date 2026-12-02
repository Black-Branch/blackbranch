// The ONE way to a token the announcements post with. Pure (no settings, no database): the server
// reads everything once into a Snapshot (announceSnapshot.ts), and `authorize` decides one action
// against that snapshot and hands out the token FROM THAT SNAPSHOT — never a fresh read, so the
// token is always the one whose session the rules were checked against.
//
// The invariant (Post as: Me): every byte posted under the enrolled person's account was written by
// that person or is the product's untouched default, goes into the room they set, with the ping
// they set, and only by a session they made while they are still an admin here. A separate account
// is everyone's, as before. That includes the placeholders' values: a go-live post's words are made
// HERE (`compose`), from the snapshot's own template and the values announceWords.ts allows for the
// enrolled person — never from a later read than the one checked.
//
// The tokens live in a module-private WeakMap keyed by the snapshot: a snapshot can be made and
// passed around, but only `authorize` can read a token out of it.

import { notTheirs, rowRefusal, type PostingMode, type PostRow } from "./announceMe.ts";
import { renderTemplate, type GoLiveFacts } from "./announceText.ts";
import { wordsFor, type StreamerSetting, type TitleSet } from "./announceWords.ts";

/** The enrolled person's session, without its token. */
export type Identity = { userId: string; sessionId: string; deviceId: string; since: string };
export type OwnerKey = "announce.template" | "announce.ping" | "announce.roomId";

export type SnapshotView = {
  mode: PostingMode;
  me: Identity | null;
  meName: string | null;
  /** site.users.is_admin of the enrolled person (null = could not be read). */
  meAdmin: boolean | null;
  accountId: string | null;
  accountTokenSet: boolean;
  roomSetting: string | null;
  pingSetting: boolean;
  /** Who last saved each setting a post depends on (absent = never saved: its default). */
  authors: Partial<Record<OwnerKey, string>>;
  /** Those set by a server variable. */
  envKeys: OwnerKey[];
  /** The go-live message in force, read in the same row as its author (null = the default). */
  template: string | null;
  /** The streamer's name setting and who last saved it. */
  streamer: StreamerSetting;
  /** The titles the site sent, newest first (read while posting as someone; null = not read). */
  titleSets: readonly TitleSet[] | null;
};
export type Snapshot = Readonly<SnapshotView>;

const SECRETS = new WeakMap<object, { me: string | null; account: string | null }>();

/** Seal what was read once. Only `authorize` reads the tokens back. */
export function makeSnapshot(view: SnapshotView, tokens: { me: string | null; account: string | null }): Snapshot {
  const s = Object.freeze({
    ...view, authors: Object.freeze({ ...view.authors }), envKeys: Object.freeze([...view.envKeys]) as OwnerKey[],
    streamer: Object.freeze({ ...view.streamer }),
    titleSets: view.titleSets ? Object.freeze(view.titleSets.map((t) => Object.freeze({ ...t }))) : null,
  });
  SECRETS.set(s, { me: tokens.me, account: tokens.account });
  return s;
}

/**
 * What is asked: a post (`golive` / `manual` / `test`, with its queued row when there is one), a
 * Join, or a read-only `check` (the Doctor, the room picker). `caller` = the server-side session's
 * id of the admin who pressed something; absent for the site's own runs.
 */
export type Action = {
  kind: "golive" | "manual" | "test" | "join" | "check"; row?: PostRow; caller?: string | null;
  /** A go-live post's first try: what the site knows now. Its words are made from these and the
   *  snapshot (`text`), so the words sent are the words checked. */
  compose?: GoLiveFacts;
};
/** `text`: the go-live post's words, when `compose` was asked. */
export type Authorized = { ok: true; token: string; userId: string | null; text?: string };
/** `final`: never worth another try with this snapshot's facts (a retry would be refused the same). */
export type Refused = { ok: false; error: string; final: boolean };

const NEEDS: Record<Action["kind"], OwnerKey[]> = {
  golive: ["announce.template", "announce.ping", "announce.roomId"],
  manual: ["announce.roomId"], test: ["announce.roomId"], join: ["announce.roomId"], check: [],
};

export function authorize(s: Snapshot, a: Action): Authorized | Refused {
  const secrets = SECRETS.get(s);
  if (!secrets) return { ok: false, error: "the account to post as could not be read", final: false };
  if (a.compose && !(a.kind === "golive" && a.row)) return { ok: false, error: "only a queued go-live post is composed", final: true };
  if (s.mode === "account") {
    return secrets.account ? { ok: true, token: secrets.account, userId: s.accountId, ...composed(s, a, null) } : { ok: false, error: "no token is set for the announcements account", final: false };
  }
  const me = s.me;
  if (!me || !secrets.me) return { ok: false, error: "no account is chosen to post as: an admin presses Use my account on the Announcements page", final: false };
  if (s.meAdmin !== true) return { ok: false, error: `${me.userId} is no longer an admin here, so the site does not post as them: an admin presses Use my account, or chooses A separate account`, final: false };
  const who = s.meName || me.userId;
  // Anything a person presses goes out under their own account only.
  if (a.caller != null && a.caller !== me.userId) return { ok: false, error: `Announcements post as ${who}. Only ${who} can do this; choose A separate account to share this.`, final: true };
  // A Join is always a person's press.
  if (a.kind === "join" && a.caller == null) return { ok: false, error: "a Join is pressed by a person", final: true };
  // The queued post itself: its maker, its time, its room, its ping.
  if (a.row) {
    if (a.row.kind !== a.kind) return { ok: false, error: "the post is not of the kind asked", final: true };
    const no = rowRefusal({ keptUserId: me.userId, keptSince: me.since, who, row: a.row, roomSetting: s.roomSetting, pingSetting: s.pingSetting });
    if (no) return { ok: false, error: no, final: true };
  } else if (a.kind === "manual" || a.kind === "test") {
    // Before a post is queued, only its maker may ask.
    if (a.caller == null) return { ok: false, error: "a post by hand is pressed by a person", final: true };
  }
  // The settings the action depends on: untouched, or last saved by the enrolled person.
  const keys = NEEDS[a.kind];
  if (keys.length) {
    const rows = keys.flatMap((k) => (s.authors[k] !== undefined ? [{ key: k, updatedBy: s.authors[k]! }] : []));
    const no = notTheirs({ keptUserId: me.userId, who, kind: a.kind === "golive" ? "golive" : "manual", rows, envKeys: s.envKeys.filter((k) => keys.includes(k)) });
    if (no) return { ok: false, error: no, final: true };
  }
  return { ok: true, token: secrets.me, userId: me.userId, ...composed(s, a, me.userId) };
}

/** The go-live words, when asked: the snapshot's template, the values allowed for `enrolled`. */
function composed(s: Snapshot, a: Action, enrolled: string | null): { text?: string } {
  if (!a.compose) return {};
  return { text: renderTemplate(s.template, wordsFor({ enrolled, streamer: s.streamer, titleSets: s.titleSets, facts: a.compose }).facts) };
}
