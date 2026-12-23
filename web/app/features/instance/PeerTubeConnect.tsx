"use client";

// Admin Panel → Platforms → PeerTube, the sign-in card: the state stream-api reads (the address
// answers, signed in as whom, the channel, embeds restricted to this site), the Connect form while
// it is not signed in and Disconnect while it is (through /api/admin/peertube). The password goes to
// the server once and is not kept. Nothing while the module is off.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { PeerTubeView } from "@/app/lib/peertubeAdmin";
import { StateLabel, SECRET_BOX } from "@/app/components/SettingRows";
import { Card } from "@/app/components/chrome";
import { btn, input } from "./parts";

function Row({ label, ok, yes, no }: { label: string; ok: boolean; yes: string; no: string }) {
  return (
    <p className="flex items-center gap-2 text-sm">
      <span className="mr-auto text-secondary">{label}</span>
      <StateLabel tone={ok ? "good" : "warn"}>{ok ? yes : no}</StateLabel>
    </p>
  );
}

export function PeerTubeConnect({ note }: { note: (m: string) => void }) {
  const [view, setView] = useState<PeerTubeView | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => getJson<PeerTubeView>("/api/admin/peertube").then(setView, () => {}), []);
  useEffect(() => { void load(); }, [load]);

  const send = async (method: "POST" | "DELETE", body?: unknown) => {
    setBusy(true);
    try {
      const res = await postJson("/api/admin/peertube", body, method);
      const b = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { note(b.error ? `PeerTube: ${b.error}` : `PeerTube: ${res.status}`); return; }
      setPassword("");
      await load();
    } catch { note("PeerTube: no answer"); }
    finally { setBusy(false); }
  };

  if (!view?.on) return null;
  const known = "error" in view ? null : view;
  return (
    <Card title="Sign-in" data-peertube-connect>
      <div className="space-y-2">
        {!known && "error" in view && <StateLabel tone="warn">{view.error}</StateLabel>}
        {known && (
          <>
            <Row label="Address" ok={known.reachable} yes="Reachable" no="Not reachable" />
            <Row label="Account" ok={known.signedIn} yes={known.account ? `Signed in as ${known.account}` : "Signed in"} no="Not signed in" />
            {known.signedIn && <Row label="Channel" ok={known.channelFound} yes="Found" no="Not found" />}
            {known.signedIn && known.restrictEmbeds && <Row label="Embeds" ok={known.embedsRestricted === true} yes="This site only" no={known.embedsRestricted === null ? "Unknown" : "Not restricted"} />}
          </>
        )}
        {/* The controls stay whatever the check says: a sign-in can always be replaced or forgotten. */}
        {!known?.signedIn && (
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void send("POST", { username: username.trim(), password }); }}>
            <input className={input} placeholder="Username" autoComplete="off" spellCheck={false} value={username} onChange={(x) => setUsername(x.target.value)} aria-label="PeerTube username" />
            <input className={input} {...SECRET_BOX} name="peertube-password" placeholder="Password" value={password} onChange={(x) => setPassword(x.target.value)} aria-label="PeerTube password" />
            <button type="submit" className={btn} disabled={busy || !username.trim() || !password}>Connect</button>
          </form>
        )}
        {(known?.signedIn || !known) && <button type="button" className={btn} disabled={busy} onClick={() => void send("DELETE")}>Disconnect</button>}
      </div>
    </Card>
  );
}
