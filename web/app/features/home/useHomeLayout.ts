"use client";
// Home's layout as this viewer sees it, and the writes Edit layout makes (widgetLayout.ts is the
// model). The person's own layout is the home_grid setting: written to this browser at once,
// mirrored into the cookie the server draws from, and — signed in — saved to the account for this
// device class through the settings sync (a phone and a computer keep their own). Read-modify-
// write against STORAGE, never this render's copy, so two edits in one go both land.
// With nothing saved under home_grid yet, the layout from before the grid (home_layout, "1:") is
// read and converted for display; it is never written (homeLayoutCookie.ts says why).
import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { settingGet, settingSet } from "@/app/lib/settingsRegistry";
import { HOME_LAYOUT_LS, HOME_LAYOUT_OLD_LS, writeHomeLayoutCookie } from "@/app/lib/homeLayoutCookie";
import { scheduleSettingsSave } from "@/app/lib/settingsSave";
import { postJson } from "@/app/lib/http";
import { HomeLayoutSeedContext } from "./HomeLayoutSeed";
import { parseLayout, resolveLayout, serializeLayout, type HomeLayout } from "./widgetLayout";

const SITE_KEY = `/api/admin/instance/${encodeURIComponent("home.layout")}`;

function subscribe(cb: () => void): () => void {
  const ours = (k: unknown) => k === HOME_LAYOUT_LS || k === HOME_LAYOUT_OLD_LS;
  const onSetting = (e: Event) => { if (ours((e as CustomEvent).detail)) cb(); };
  const onStorage = (e: StorageEvent) => { if (e.key == null || ours(e.key)) cb(); };
  window.addEventListener("bb:setting", onSetting);
  window.addEventListener("bb:settings-hydrated", cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("bb:setting", onSetting);
    window.removeEventListener("bb:settings-hydrated", cb);
    window.removeEventListener("storage", onStorage);
  };
}

/** The person's layout as stored: the new key, else (never saved there) the old key's. */
function readMine(): string | null {
  const now = settingGet(HOME_LAYOUT_LS);
  return now !== null ? now : settingGet(HOME_LAYOUT_OLD_LS);
}

/** Write the person's layout ("" = follow the site's). Only ever the new key. */
function writeMine(value: string, signedIn: boolean): void {
  settingSet(HOME_LAYOUT_LS, value);
  writeHomeLayoutCookie(value);
  window.dispatchEvent(new window.CustomEvent("bb:setting", { detail: HOME_LAYOUT_LS }));
  if (signedIn) scheduleSettingsSave();
}

export function useHomeLayout(signedIn: boolean) {
  const { site, mine: seedMine, setSite, isAdmin, isMod = false } = useContext(HomeLayoutSeedContext);
  const mine = useSyncExternalStore(subscribe, readMine, () => seedMine);
  const layout = useMemo(() => resolveLayout(site, mine), [site, mine]);

  const update = useCallback((fn: (l: HomeLayout) => HomeLayout) => {
    writeMine(serializeLayout(fn(resolveLayout(site, readMine()))), signedIn);
  }, [site, signedIn]);
  /** Back to the site's layout. */
  const reset = useCallback(() => writeMine("", signedIn), [signedIn]);

  /** An admin's "Use for everyone": the site's layout becomes this one, and the admin's own page
   *  follows it from then on. False when the server refused. */
  const saveForEveryone = useCallback(async (): Promise<boolean> => {
    const value = serializeLayout(resolveLayout(site, readMine()));
    const res = await postJson(SITE_KEY, { value }, "PUT").catch(() => null);
    if (!res?.ok) return false;
    setSite(value);
    writeMine("", signedIn);
    return true;
  }, [site, setSite, signedIn]);
  /** An admin's "Site back to the default": the site's own layout is cleared. */
  const clearSite = useCallback(async (): Promise<boolean> => {
    const res = await postJson(SITE_KEY, undefined, "DELETE").catch(() => null);
    if (!res?.ok) return false;
    setSite(null);
    return true;
  }, [setSite]);

  return { layout, update, reset, saveForEveryone, clearSite, isAdmin, isMod, hasOwn: parseLayout(mine) !== null, siteSet: parseLayout(site) !== null };
}
