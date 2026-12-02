// The server's answer to "is this a narrow viewport?" — so the FIRST PAINT of the stream page is
// already the phone shape on a phone. Without it the server renders the computer shape (it
// cannot measure a screen), the phone paints that, and hydration then swaps the dock for the
// chat panel in front of the viewer: the front page jumped by 0.8–1.3 layout-shift on every
// phone reload (task 65).
//
// Order: the device's own record (the `bb_narrow` cookie, written by the page after every load
// from the real media query — see NarrowHintProvider), then the browser's mobile hint
// (Sec-CH-UA-Mobile, sent by Chromium browsers by default), then the user agent. A wrong guess
// costs exactly what every phone paid before: one correction after hydration, and the cookie
// makes the next load right.
//
// Pure and import-free: page.tsx (a Server Component) calls it.
export const NARROW_COOKIE = "bb_narrow";

/** A phone's user agent. Android tablets leave out "Mobile", and an iPad says "Macintosh" or "iPad":
 *  both are wide enough for the computer shape (768 px and up), so neither matches. */
const PHONE_UA = /\bMobi|iPhone|iPod|Windows Phone/i;

export function narrowHint(req: { cookie?: string | null; chMobile?: string | null; userAgent?: string | null }): boolean {
  if (req.cookie === "1") return true;
  if (req.cookie === "0") return false;
  if (req.chMobile === "?1") return true;
  if (req.chMobile === "?0") return false;
  return PHONE_UA.test(req.userAgent ?? "");
}

/**
 * The `document.cookie` assignment that records this device's answer, or null when the cookie
 * already says it (so a reload writes nothing). A year: it is a layout fact about the device, and
 * a stale one is corrected on the next load.
 */
export function narrowCookieWrite(cookieHeader: string, narrow: boolean, secure = false): string | null {
  const want = narrow ? "1" : "0";
  if (readNarrowCookie(cookieHeader) === want) return null;
  return `${NARROW_COOKIE}=${want}; path=/; max-age=31536000; samesite=lax${secure ? "; secure" : ""}`;
}

/** The cookie's value from a `Cookie` header / `document.cookie` string, or null. */
function readNarrowCookie(cookieHeader: string): string | null {
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === NARROW_COOKIE) return part.slice(eq + 1).trim();
  }
  return null;
}
