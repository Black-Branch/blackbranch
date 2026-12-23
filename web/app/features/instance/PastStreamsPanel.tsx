"use client";

// Admin Panel → Stream → Past streams: the Chapters card. Pick a past stream (newest first, by date
// and title), its chapters in YouTube's description form (one line each: a time, then the title),
// times from the zero the site's player counts from; Save replaces them on the site and its PeerTube
// recordings, and an empty box clears them (GET/POST /api/admin/stream/chapters, streamChapters.ts).
// Chapters sent by any route show here, so they are edited here.

import { useEffect, useState } from "react";
import { Card } from "@/app/components/chrome";
import { getJson, postJson } from "@/app/lib/http";
import { btn, input } from "./parts";

type Row = { streamId: string; title: string; when: string | null };
const PATH = "/api/admin/stream/chapters";
const textarea = "w-full rounded-lg border border-edge bg-surface-1 px-3 py-2 font-mono text-xs leading-5 text-body placeholder:text-muted outline-none focus:border-edge-strong";

export default function PastStreamsPanel({ note }: { note: (m: string) => void }) {
  const [streams, setStreams] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getJson<{ streams: Row[] }>(PATH, { cache: "no-store" })
      .then((b) => { setStreams(b.streams); setPicked(b.streams[0]?.streamId ?? ""); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "could not load"));
  }, []);

  useEffect(() => {
    if (!picked) return;
    let live = true;
    getJson<{ block: string }>(`${PATH}?stream=${encodeURIComponent(picked)}`, { cache: "no-store" })
      .then((b) => { if (live) setText(b.block); })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : "could not load"); });
    return () => { live = false; };
  }, [picked]);

  const save = async () => {
    if (text === null) return;
    setBusy(true);
    setRefused(null);
    try {
      const res = await postJson(PATH, { streamId: picked, block: text });
      const b = ((await res.json().catch(() => ({}))) ?? {}) as { error?: unknown; stored?: number };
      if (res.ok) note(b.stored ? "Chapters saved." : "Chapters cleared.");
      else setRefused(typeof b.error === "string" ? b.error : `Not saved (${res.status})`);
    } catch { note("Not saved"); }
    finally { setBusy(false); }
  };

  if (error) return <Card title="Chapters"><p className="text-sm text-red-300">Could not load: {error}</p></Card>;
  if (!streams) return <Card title="Chapters"><p role="status" className="text-sm text-muted">Loading…</p></Card>;
  return (
    <Card title="Chapters" data-chapters-card>
      {streams.length === 0 ? <p className="text-xs text-secondary">No past streams</p> : (
        <div className="space-y-3">
          <select className={`${input} w-full`} value={picked} onChange={(e) => { setText(null); setRefused(null); setPicked(e.target.value); }} aria-label="Stream">
            {streams.map((s) => <option key={s.streamId} value={s.streamId}>{s.when ? `${s.when} · ${s.title}` : s.title}</option>)}
          </select>
          <textarea className={`${textarea} min-h-48`} value={text ?? ""} disabled={text === null} onChange={(e) => setText(e.target.value)}
            aria-label="Chapters" spellCheck={false} />
          {refused && <p className="text-xs text-red-300" role="alert" data-chapters-refused>{refused}</p>}
          <button type="button" className={btn} disabled={busy || text === null} onClick={() => void save()}>Save</button>
        </div>
      )}
    </Card>
  );
}
