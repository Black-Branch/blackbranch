// Task 65: the server's guess at the viewport. The device's own record wins, then the browser's
// mobile hint, then the user agent; the record is written only when it changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { narrowHint, narrowCookieWrite, NARROW_COOKIE } from "./viewportHint.ts";
const readNarrowCookie = (jar: string) => /(?:^|;\s*)bb_narrow=([^;]*)/.exec(jar)?.[1] ?? null;

const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID_TABLET = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const FIREFOX_DESKTOP = "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0";

test("a phone with no record is guessed narrow from its user agent; tablets and computers are not", () => {
  assert.equal(narrowHint({ userAgent: PIXEL }), true);
  assert.equal(narrowHint({ userAgent: IPHONE }), true);
  assert.equal(narrowHint({ userAgent: IPAD }), false);
  assert.equal(narrowHint({ userAgent: ANDROID_TABLET }), false);
  assert.equal(narrowHint({ userAgent: FIREFOX_DESKTOP }), false);
  assert.equal(narrowHint({}), false, "nothing known: the computer shape, as before");
});

test("the browser's own mobile hint beats the user agent", () => {
  assert.equal(narrowHint({ chMobile: "?0", userAgent: PIXEL }), false);
  assert.equal(narrowHint({ chMobile: "?1", userAgent: FIREFOX_DESKTOP }), true);
  assert.equal(narrowHint({ chMobile: "junk", userAgent: PIXEL }), true, "an unreadable hint falls through");
});

test("the device's own record beats every guess, both ways; junk in it is ignored", () => {
  assert.equal(narrowHint({ cookie: "0", chMobile: "?1", userAgent: PIXEL }), false, "a phone browser in a wide window");
  assert.equal(narrowHint({ cookie: "1", chMobile: "?0", userAgent: FIREFOX_DESKTOP }), true, "a narrowed desktop window");
  assert.equal(narrowHint({ cookie: "yes", userAgent: PIXEL }), true);
  assert.equal(narrowHint({ cookie: "", userAgent: FIREFOX_DESKTOP }), false);
});

test("the record is written when it is missing or wrong, and not on a reload that already has it", () => {
  assert.equal(narrowCookieWrite("", true), `${NARROW_COOKIE}=1; path=/; max-age=31536000; samesite=lax`);
  assert.equal(narrowCookieWrite("a=b; bb_narrow=1", false), `${NARROW_COOKIE}=0; path=/; max-age=31536000; samesite=lax`);
  assert.equal(narrowCookieWrite("a=b; bb_narrow=1", true), null);
  assert.equal(narrowCookieWrite("bb_narrow=0;x=1", false), null);
  assert.equal(narrowCookieWrite("xbb_narrow=1", true) !== null, true, "another cookie's name is not this one");
});

test("on https the record is a secure cookie, like the layout cookie beside it (N4)", () => {
  assert.equal(narrowCookieWrite("", true, true), `${NARROW_COOKIE}=1; path=/; max-age=31536000; samesite=lax; secure`);
  assert.equal(narrowCookieWrite("", false, false), `${NARROW_COOKIE}=0; path=/; max-age=31536000; samesite=lax`);
  assert.equal(narrowCookieWrite("bb_narrow=1", true, true), null, "already right: nothing written");
});

test("restart: what one load writes, the next load's server reads back as the same answer", () => {
  for (const narrow of [true, false]) {
    const write = narrowCookieWrite("other=1", narrow)!;
    const jar = `other=1; ${write.split(";")[0]}`;
    // The server reads the opposite guess from the user agent, and the record still wins.
    assert.equal(narrowHint({ cookie: readNarrowCookie(jar), userAgent: narrow ? FIREFOX_DESKTOP : PIXEL }), narrow);
    // retry: the same load again writes nothing more.
    assert.equal(narrowCookieWrite(jar, narrow), null);
  }
});
