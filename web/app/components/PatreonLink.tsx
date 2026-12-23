"use client";

// The Patreon row (task 71): on Linked accounts and in the Support panel. Linked or not, what the
// person's Patreon gives here and until when, and Link / Check again / Unlink. Renders nothing on a
// site where linking Patreon is not set up. Its data is GET /api/billing/patreon; the words are
// patreonCopy.ts's.
import { useCallback, useEffect, useState } from "react";
import PlatformIcon, { PLATFORM_COLORS } from "@/app/components/PlatformIcon";
import { Tile } from "@/app/components/chrome";
import { getJson, postJson } from "@/app/lib/http";
import { patreonWords } from "@/app/lib/patreonCopy";
import type { PatreonStatus } from "@/app/lib/subscriptions/patreon";

const COLOR = PLATFORM_COLORS.patreon ?? "#ff6155";
const BTN = "text-xs font-medium px-3 py-1.5 rounded-lg border border-edge bg-surface-1 hover:bg-surface-2 text-body transition-colors disabled:opacity-40";

async function errorOf(res: Response): Promise<string> {
  const b = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof b.error === "string" ? b.error : "That didn’t work — try again in a moment.";
}

export default function PatreonLink({ className = "" }: { className?: string }) {
  const [s, setS] = useState<PatreonStatus | null>(null);
  const [busy, setBusy] = useState<"link" | "check" | "unlink" | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => {
    getJson<PatreonStatus>("/api/billing/patreon", { cache: "no-store" }).then(setS).catch(() => setS(null));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!s?.offered) return null;
  const words = patreonWords(s);

  async function link() {
    setBusy("link");
    setNote(null);
    try {
      const res = await postJson("/api/billing/patreon/link", {});
      if (!res.ok) { setNote(await errorOf(res)); return; }
      const { authorizationUrl } = (await res.json()) as { authorizationUrl: string };
      window.location.assign(authorizationUrl);
    } catch { setNote("That didn’t work — try again in a moment."); }
    finally { setBusy(null); }
  }
  async function check() {
    setBusy("check");
    setNote(null);
    try {
      const res = await postJson("/api/billing/patreon/check", {});
      if (!res.ok) { setNote(await errorOf(res)); return; }
      setS((await res.json()) as PatreonStatus);
      setNote("Checked with Patreon just now.");
    } catch { setNote("That didn’t work — try again in a moment."); }
    finally { setBusy(null); }
  }
  async function unlink() {
    setBusy("unlink");
    setNote(null);
    try {
      const res = await postJson("/api/billing/patreon", {}, "DELETE");
      if (!res.ok) { setNote(await errorOf(res)); return; }
      load();
    } catch { setNote("That didn’t work — try again in a moment."); }
    finally { setBusy(null); }
  }

  return (
    <div className={className}>
    <Tile>
    <div className="flex items-center gap-4">
      <div className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg" style={{ backgroundColor: `${COLOR}22`, color: COLOR }}>
        <PlatformIcon platform="patreon" size="1.1em" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-body">Patreon</div>
        <div className={`text-xs ${words.warn ? "text-amber-300" : "text-muted"}`}>{words.line}</div>
        {note && <div role="status" className="text-xs text-secondary">{note}</div>}
      </div>
      <div className="shrink-0 flex flex-wrap items-center justify-end gap-3">
        {!s.linkedAt ? (
          <button onClick={link} disabled={busy !== null} className={BTN} style={busy ? {} : { borderColor: `${COLOR}44` }}>
            {busy === "link" ? "…" : "Link Patreon"}
          </button>
        ) : (
          <>
            {words.canCheck && (
              <button onClick={check} disabled={busy !== null} className={BTN}>{busy === "check" ? "Checking…" : "Check again"}</button>
            )}
            <button onClick={unlink} disabled={busy !== null} className="text-xs text-muted hover:text-red-400 transition-colors disabled:opacity-40">
              {busy === "unlink" ? "…" : "Unlink"}
            </button>
          </>
        )}
      </div>
    </div>
    </Tile>
    </div>
  );
}
