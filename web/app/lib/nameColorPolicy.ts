// Whose own name color a platform's chat line shows — the admin's choice per platform
// (instance keys chat.ownNameColor.<platform>: everyone · subs · nobody; stream.place has no subs).
// The server writes the choices that are not "everyone" onto the <html> element
// (nameColorPolicyAttribute, read per request in app/layout.tsx), so every page and window
// reads them from its first line; chatNameColor.ts applies them.

export const NAME_COLOR_ATTRIBUTE = "data-bb-name-colors";
export type OwnNameColor = "everyone" | "subs" | "nobody";
export type NameColorPolicy = Readonly<Partial<Record<string, OwnNameColor>>>;
/** The platforms the choice exists for: the instance key is `chat.ownNameColor.<id>`. */
export const NAME_COLOR_PLATFORMS = ["twitch", "kick", "youtube", "streamplace"] as const;

const VALUES = new Set<string>(["everyone", "subs", "nobody"]);

/** The attribute's text (JSON of platform → choice) as a policy; anything else is dropped. */
export function parseNameColorPolicy(raw: string | null | undefined): NameColorPolicy {
  if (!raw) return {};
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return {}; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, OwnNameColor> = {};
  for (const p of NAME_COLOR_PLATFORMS) {
    const c = (v as Record<string, unknown>)[p];
    if (typeof c === "string" && VALUES.has(c)) out[p] = c as OwnNameColor;
  }
  return out;
}

let cached: { raw: string | null; policy: NameColorPolicy } | null = null;

/** Where the server's reader is found while a page is rendered on the server (nameColorPolicyServer.ts
 *  puts it there): a chat row drawn there must be drawn as the browser will, because hydration keeps
 *  the server's style attribute. */
export const NAME_COLOR_SERVER_READER = Symbol.for("bb.nameColorPolicy.read");

/** This page's policy: the <html> attribute in the browser, the settings on the server; none
 *  (everyone's color shows) when neither is there. */
export function nameColorPolicy(): NameColorPolicy {
  const serverRead = typeof document === "undefined"
    ? (globalThis as Record<symbol, (() => string) | undefined>)[NAME_COLOR_SERVER_READER]
    : undefined;
  const raw = typeof document !== "undefined"
    ? document.documentElement?.getAttribute(NAME_COLOR_ATTRIBUTE) ?? null
    : serverRead ? serverRead() : null;
  if (!cached || cached.raw !== raw) cached = { raw, policy: parseNameColorPolicy(raw) };
  return cached.policy;
}
