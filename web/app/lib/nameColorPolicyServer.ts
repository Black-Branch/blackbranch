// The name color choices for the <html> element (nameColorPolicy.ts says why): read from the
// settings at every request, so a saved choice reaches the next page opened. SERVER ONLY.
import { instanceString } from "./instanceConfigServer.ts";
import { NAME_COLOR_PLATFORMS, NAME_COLOR_SERVER_READER, parseNameColorPolicy } from "./nameColorPolicy.ts";

/** JSON of every platform whose choice is not "everyone" (`{}` when none is). */
export function nameColorPolicyAttribute(read: (key: string) => string | null = instanceString): string {
  const out: Record<string, string> = {};
  for (const p of NAME_COLOR_PLATFORMS) {
    const v = read(`chat.ownNameColor.${p}`);
    if (v && v !== "everyone") out[p] = v;
  }
  // Through the parser: only a known platform and choice reaches the page.
  return JSON.stringify(parseNameColorPolicy(JSON.stringify(out)));
}

// Chat rows rendered on the server read the same settings (nameColorPolicy.ts NAME_COLOR_SERVER_READER):
// the layout imports this file, so the reader is in place before any page under it renders.
(globalThis as Record<symbol, () => string>)[NAME_COLOR_SERVER_READER] = () => nameColorPolicyAttribute();
