"use client";

// Is the viewer a site mod? The member card mounts on every click, so this
// must not refetch per card: one in-flight promise per page load, shared.

import { useEffect, useState } from "react";
import { getJson } from "./http.ts";

let cached: Promise<boolean> | null = null;

function load(): Promise<boolean> {
  cached ??= getJson<{ isMod?: boolean }>("/api/me")
    .then((d) => !!d.isMod)
    .catch(() => false);
  return cached;
}

export function useSiteMod(): boolean {
  const [isMod, setIsMod] = useState(false);
  useEffect(() => {
    let live = true;
    void load().then((v) => { if (live) setIsMod(v); });
    return () => { live = false; };
  }, []);
  return isMod;
}
