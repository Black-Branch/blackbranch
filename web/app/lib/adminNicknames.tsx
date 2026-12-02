"use client";
// Admin nicknames in the browser (ADR 0148): the names an admin gave people, shown to admins only,
// IN PLACE of the person's name (their colour, badges and style stay; only the letters change).
// The real name stays one step away: on hover, on the person's card, in a mod action's
// confirmation and in the Mod history. A mention typed with @ still writes the real name.
//
// The list is asked for ONLY on an admin's page (BadgesContext's /api/me says isAdmin) and only
// from GET /api/admin/nicknames, which refuses anyone else — so a viewer's or a moderator's
// browser never asks and never holds one, and their render is the same as before nicknames
// existed. A page shown to an audience (the OBS chat source, /overlay/chat) wraps itself in
// <AdminNicknamesOff>, so even an admin-signed-in source shows none unless its URL asks for them.
// Keys are a site account's Matrix id or a canonical stream id; the server answers under every id
// a person is known by, so a line looks up the ids it has (matrix first).
import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useBadges } from "./BadgesContext.tsx";
import { useModIds, modIdsNow } from "./modIdentity.ts";
import { withNicknameKeys, type ChatPerson, type ChatDirectory } from "./chatDirectory.ts";

let map: Record<string, string> | null = null;
let loading = false;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

let again = false;
function load(): void {
  // A read asked for while one is out (a save landing mid-read) runs once that one ends.
  if (loading) { again = true; return; }
  loading = true;
  fetch("/api/admin/nicknames", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((d: { nicknames?: Record<string, string> }) => { map = d.nicknames ?? {}; emit(); })
    .catch(() => { /* not loaded: the next admin render asks again */ })
    .finally(() => { loading = false; if (again) { again = false; load(); } });
}

const Off = createContext(false);

/** Wraps a page an audience sees: no nickname inside it, whoever is signed in. */
export function AdminNicknamesOff({ children }: { children: ReactNode }) {
  return <Off.Provider value>{children}</Off.Provider>;
}

/** True only on an admin's page, outside an <AdminNicknamesOff>. */
export function useAdminNicknamesOn(): boolean {
  const { isAdmin } = useBadges();
  const off = useContext(Off);
  return isAdmin && !off;
}

export type NicknameIds = { matrixId?: string | null; canonicalId?: string | null };

/** The whole list on an admin's page (asked for once), else null. */
function useNicknameMap(): Record<string, string> | null {
  const on = useAdminNicknamesOn();
  useEffect(() => { if (on && map === null) load(); }, [on]);
  const snap = useSyncExternalStore(subscribe, () => map, () => null);
  return on ? snap : null;
}

const lookup = (snap: Record<string, string>, ids: NicknameIds): string | null =>
  (ids.matrixId ? snap[ids.matrixId] : undefined) ?? (ids.canonicalId ? snap[ids.canonicalId] : undefined) ?? null;

/** The admin's nickname for this person, or null — always null for anyone but an admin. */
export function useAdminNickname(ids: NicknameIds): string | null {
  const snap = useNicknameMap();
  return snap ? lookup(snap, ids) : null;
}

/** What an admin hovers to see who a nickname is. */
export function nicknameTitle(nick: string, realName: string): string {
  return `${nick} — ${realName} (your nickname for them; only admins see it)`;
}

/** A person's name as the page's reader sees it: for an admin, their nickname IN PLACE of the
 *  name, the real name on hover; for anyone else exactly `name`, nothing added. A line that carries
 *  only a public id (a platform chatter) is resolved like a moderator's controls resolve it. */
export function NickName({ name, matrixId, canonicalId, publicId }: { name: string; publicId?: string | null } & NicknameIds) {
  const on = useAdminNicknamesOn();
  const ids = useModIds({ publicId, matrixId, canonicalId }, on && !matrixId);
  const nick = useAdminNickname(ids);
  if (!nick) return name;
  return <span data-admin-nick="" title={nicknameTitle(nick, name)}>{nick}</span>;
}

/** A name a chat line carries as text only (a reply's header): who it is comes from the chat
 *  directory, then it renders like NickName. */
export function NickNameIn({ name, directory }: { name: string; directory?: ChatDirectory }) {
  const person = directory?.byKey.get(name.toLowerCase());
  return <NickName name={name} matrixId={person?.matrixId} publicId={person?.publicId} />;
}

/** The chat composer's @-candidates on an admin's page: each person also answers to the admin's
 *  nickname for them, and still writes their real name (chatDirectory.ts withNicknameKeys). */
export function useNicknamedPeople(people: readonly ChatPerson[]): readonly ChatPerson[] {
  const snap = useNicknameMap();
  if (!snap) return people;
  // A platform chatter's ids come from the resolver's cache, which their chat rows already filled.
  return withNicknameKeys(people, (p) => lookup(snap, p.matrixId ? { matrixId: p.matrixId } : modIdsNow(p.publicId) ?? {}));
}

/** Set (a string) or clear (null) a nickname; resolves to null on success, else the words of the
 *  refusal. The list is read again afterwards, so every row on the page follows. */
export async function saveAdminNickname(ids: NicknameIds, nickname: string | null): Promise<string | null> {
  const body = ids.matrixId ? { matrixId: ids.matrixId, nickname } : { canonicalId: ids.canonicalId, nickname };
  const res = await fetch("/api/admin/nicknames", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => null);
  if (!res?.ok) {
    const d = (await res?.json().catch(() => null)) as { error?: string } | null;
    return d?.error ?? "Couldn't save the nickname.";
  }
  load();
  return null;
}
