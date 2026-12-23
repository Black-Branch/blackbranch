"use client";

// Admin Panel → Platforms → Emotes → GIFs: who may send a GIF, the seconds between one person's GIFs,
// and the highest rating a GIF search returns (site.chat_settings, /api/admin/chat/gifs). Off also
// draws every GIF in chat as its text. Labels only.

import { useEffect, useState, type FormEvent } from "react";
import { postJson } from "@/app/lib/http";
import type { GifSettings } from "@/app/lib/chatGifSettings";
import { GIF_GAP_MAX } from "@/app/lib/chatGifSettings";
import { SettingRow, CardSave, boxClass } from "@/app/components/SettingRows";
import { Card } from "@/app/components/chrome";

const MODES: readonly { v: GifSettings["gifMode"]; label: string }[] = [
  { v: "off", label: "Off" }, { v: "subscribers", label: "Subscribers" }, { v: "everyone", label: "Everyone" },
];
const RATINGS: readonly { v: GifSettings["gifRating"]; label: string }[] = [
  { v: "g", label: "G" }, { v: "pg", label: "PG" }, { v: "pg-13", label: "PG-13" }, { v: "r", label: "R" },
];

export default function GifSettingsCard({ note }: { note: (m: string) => void }) {
  const [saved, setSaved] = useState<GifSettings | null>(null);
  const [draft, setDraft] = useState<GifSettings | null>(null);
  const [gap, setGap] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    fetch("/api/admin/chat/gifs", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((s: GifSettings | null) => { if (!gone && s) { setSaved(s); setDraft(s); setGap(String(s.gifGapSeconds)); } })
      .catch(() => {});
    return () => { gone = true; };
  }, []);

  const gapN = Number(gap);
  const gapOk = gap.trim() !== "" && Number.isInteger(gapN) && gapN >= 0 && gapN <= GIF_GAP_MAX;
  const changes = !saved || !draft ? 0
    : Number(draft.gifMode !== saved.gifMode) + Number(gapOk && gapN !== saved.gifGapSeconds) + Number(draft.gifRating !== saved.gifRating);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!saved || !draft || !changes) return;
    const body: Partial<GifSettings> = {};
    if (draft.gifMode !== saved.gifMode) body.gifMode = draft.gifMode;
    if (gapOk && gapN !== saved.gifGapSeconds) body.gifGapSeconds = gapN;
    if (draft.gifRating !== saved.gifRating) body.gifRating = draft.gifRating;
    setBusy(true);
    try {
      const res = await postJson("/api/admin/chat/gifs", body);
      const j = (await res.json().catch(() => ({}))) as Partial<GifSettings> & { error?: string };
      if (!res.ok || !j.gifMode) { note(`GIFs: ${j.error ?? "not saved"}`); return; }
      const s = j as GifSettings;
      setSaved(s); setDraft(s); setGap(String(s.gifGapSeconds));
      note("GIFs saved.");
    } catch { note("GIFs: not saved (network)"); }
    finally { setBusy(false); }
  }

  return (
    <Card as="form" title="GIFs" aria-label="GIFs" onSubmit={(e) => void save(e)} data-gif-settings="">
      {draft && (
        <div className="space-y-1.5">
          <SettingRow layout="line" name="Who can send" labelFor="gif-mode" control={
            <select id="gif-mode" className={boxClass("short")} value={draft.gifMode} disabled={busy}
              onChange={(e) => setDraft({ ...draft, gifMode: e.target.value as GifSettings["gifMode"] })}>
              {MODES.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}
            </select>
          } />
          <SettingRow layout="line" name="Seconds between GIFs" labelFor="gif-gap" control={
            <input id="gif-gap" className={boxClass("number")} inputMode="numeric" value={gap} disabled={busy}
              onChange={(e) => setGap(e.target.value)} aria-invalid={gapOk ? undefined : true} />
          } />
          <SettingRow layout="line" name="Rating" labelFor="gif-rating" control={
            <select id="gif-rating" className={boxClass("short")} value={draft.gifRating} disabled={busy}
              onChange={(e) => setDraft({ ...draft, gifRating: e.target.value as GifSettings["gifRating"] })}>
              {RATINGS.map((r) => <option key={r.v} value={r.v}>{r.label}</option>)}
            </select>
          } />
        </div>
      )}
      <CardSave changes={changes} busy={busy} what="GIFs" />
    </Card>
  );
}
