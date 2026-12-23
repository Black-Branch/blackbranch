// A GIF sent from the Community composer (rooms, threads, DMs) through the GIPHY picker.
//
// GIPHY's files may not be copied, so nothing is uploaded: the event is an ordinary m.text whose body
// is the GIF's GIPHY address (a client that knows nothing more shows the link; Discord shows it as a
// GIF by itself through the bridge), with one extra content field, MATRIX_GIF_KEY, holding the entry
// the live chat stores for a GIF (id, url, w, h) and its bracketed title. In an encrypted room the
// field is inside the encrypted content like the rest.
//
// The row draws the GIF from the field only when the field passes the GIF address rule
// (config/gif-address.mjs, the live chat's) and the body is exactly its address; anything else is an
// ordinary text row. Anyone can write the field: the rule is what keeps the drawn address GIPHY's.
import { GIF_ADDRESS } from "./gifAddress.generated.mjs";
import { gifLine } from "./gifLine.ts";
import type { ChatGif } from "./chatMsg.ts";

/** The content field a site-sent GIF rides in.
 *  @test-only exported so the row test can write hand-made events with it; this module is its caller. */
export const MATRIX_GIF_KEY = "io.blackbranch.gif";

export type MatrixGif = ChatGif & { title: string };

/** The event content for a picked GIF, or null when its id or address fails the rule (nothing is
 *  sent). The title is the bracketed one a live-chat line keeps (gifLine). */
export function matrixGifContent(g: { id: string; title: string; url: string; w?: number; h?: number }): Record<string, unknown> | null {
  const line = gifLine(g);
  if (!line) return null;
  const entry = line.gifs[line.text]!;
  return { msgtype: "m.text", body: entry.url, [MATRIX_GIF_KEY]: { ...entry, title: line.text } };
}

/** The GIF a message's content carries, or null: an m.text whose body is the field's address
 *  exactly, the field's id, address and title held to the rule, a size only when both sides are. */
export function matrixGif(content: Record<string, unknown>): MatrixGif | null {
  if (content.msgtype !== "m.text") return null;
  const f = content[MATRIX_GIF_KEY];
  if (!f || typeof f !== "object" || Array.isArray(f)) return null;
  const title = GIF_ADDRESS.placeholder((f as Record<string, unknown>).title) ?? "[GIF]";
  const g = (GIF_ADDRESS.gifMap({ [title]: f }) as Record<string, ChatGif> | null)?.[title];
  return g && content.body === g.url ? { ...g, title } : null;
}
