"use client";

// Open suspicious marks (automod): who, why (fixed text), the latest evidence, and
// Clear. Mods only — the route checks. A mark changes nothing about what a person can post.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { UserMark } from "@/app/lib/userMarks";
import { Card, Tile } from "@/app/components/chrome";
import { btn, timeAgo } from "../shared";

export default function MarksSection({ note }: { note: (m: string) => void }) {
  const [marks, setMarks] = useState<UserMark[] | null>(null);
  const load = useCallback(() => {
    getJson<{ marks: UserMark[] }>("/api/mod/marks").then((d) => setMarks(d.marks)).catch(() => setMarks([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!marks || marks.length === 0) return null;
  async function clear(id: number) {
    const res = await postJson(`/api/mod/marks/${id}/clear`, {}).catch(() => null);
    note(res?.ok ? "Mark cleared." : "Couldn't clear that mark — try again.");
    load();
  }
  return (
    <Card title="Marked by automod" aria-label="Suspicious marks">
      <ul className="space-y-2">
        {marks.map((m) => (
          <Tile as="li" key={m.id} trailing={<button type="button" className={btn} onClick={() => void clear(m.id)}>Clear</button>}>
            <div className="text-xs">
              <div className="text-secondary">
                <span className="font-medium text-body">{m.platformUser ?? m.matrixId ?? m.canonicalId}</span>
                {m.platform && <span className="ml-2 text-muted">{m.platform}</span>}
                <span className="ml-2 text-muted">{timeAgo(m.createdAt)}</span>
              </div>
              <div className="text-amber-300/90">{m.reason}</div>
              {m.evidence[0] && <div className="text-body-dim break-words">latest: “{m.evidence[0].text.slice(0, 160)}”</div>}
            </div>
          </Tile>
        ))}
      </ul>
    </Card>
  );
}
