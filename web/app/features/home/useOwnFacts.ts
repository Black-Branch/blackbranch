"use client";
import { useCallback, useEffect, useState } from "react";
import { writeHomeCardFacts } from "@/app/lib/homeLayoutCookie";
import { Q_DEVICE_MOBILE } from "@/app/lib/deviceQueries";
import { ME_ASSUMED, PAGE_SCALES, type MeFacts } from "./cardRows";

// What Home's own card really draws (task 102, after the lead's look): its bio line, its read line,
// the page text size and whether the phone's 16 px field text applies. The first frame counts the
// card from what the SERVER read (the layout cookie's facts, or every one assumed on a device's
// first load), so it draws exactly what the server drew. What the page MEASURES (the page size, the
// phone flag) outranks that seed as soon as it is known; the lines follow once the card has its
// data. The count follows (one move, only when the cookie was out of date) and the cookie is written
// for the signed-in account, so the next load agrees.

/** The media query of the phone's field floor (globals.css "A phone's text fields and taps").
 *  @test-only named here so useOwnFacts.render.test.ts ties it to the stylesheet's query. */
export const PHONE_FIELD_QUERY = Q_DEVICE_MOBILE;

/** The page text size the card is drawn at (settingsRegistry pageSize: --page-scale on <html>);
 *  null outside Text › Pages' range (the count then assumes every size). */
function pageScale(): number | null {
  if (typeof document === "undefined") return null;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--page-scale").trim();
  const s = raw === "" ? 1 : Number(raw);
  const [lo, , hi] = PAGE_SCALES;
  return s >= lo && s <= hi ? Math.round(s * 100) / 100 : null;
}

export function useOwnFacts(seed: MeFacts | null, signedInAs: string | null): { facts: MeFacts; report: (lines: { bio: boolean; read: boolean }) => void } {
  const [lines, setLines] = useState<{ bio: boolean; read: boolean } | null>(null);
  const [scale, setScale] = useState<number | null>(null);
  const [field, setField] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(PHONE_FIELD_QUERY) : null;
    const read = () => { setScale(pageScale()); setField(mq ? mq.matches : null); };
    read();
    window.addEventListener("bb:setting", read);
    window.addEventListener("bb:settings-hydrated", read);
    mq?.addEventListener?.("change", read);
    return () => {
      window.removeEventListener("bb:setting", read);
      window.removeEventListener("bb:settings-hydrated", read);
      mq?.removeEventListener?.("change", read);
    };
  }, []);
  const report = useCallback((l: { bio: boolean; read: boolean }) => {
    setLines((was) => (was && was.bio === l.bio && was.read === l.read ? was : l));
  }, []);
  const base = seed ?? ME_ASSUMED;
  const facts: MeFacts = {
    ...(lines ?? { bio: base.bio, read: base.read }),
    scale: scale ?? (lines ? null : base.scale),
    phoneField: field ?? (lines ? null : base.phoneField ?? null),
  };
  useEffect(() => {
    if (signedInAs && lines) writeHomeCardFacts({ ...lines, scale, phoneField: field }, signedInAs);
  }, [signedInAs, lines, scale, field]);
  return { facts, report };
}
