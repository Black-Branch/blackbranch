// The Webhooks page's words, pure: an endpoint's state line and a delivery's row. WebhooksPanel.tsx
// shows them; webhooksWords.test.ts pins them.

import type { WebhookDelivery, WebhookEndpoint } from "../../lib/webhooks/webhooksAdmin.ts";

/** Minutes → "just now", "5 min", "3 h", "2 days". */
function span(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 1) return "just now";
  if (m < 120) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`;
}
const since = (iso: string, now: number) => { const s = span(now - Date.parse(iso)); return s === "just now" ? s : `${s} ago`; };

/** The endpoint's state, as the Doctor says it: off · failing since … · ok (last delivered …) · nothing sent yet. */
export function endpointState(e: Pick<WebhookEndpoint, "enabled" | "failingSince" | "lastDeliveredAt" | "pending" | "dropped">, now: number = Date.now()): { tone: "off" | "fail" | "ok" | "idle"; words: string } {
  if (!e.enabled) return { tone: "off", words: "Off" };
  const queue = [e.pending > 0 ? `${e.pending} waiting` : "", e.dropped > 0 ? `${e.dropped} dropped (queue full)` : ""].filter(Boolean).join(" · ");
  const tail = queue ? ` · ${queue}` : "";
  if (e.failingSince) return { tone: "fail", words: `Failing since ${since(e.failingSince, now)}${tail}` };
  if (e.lastDeliveredAt) return { tone: "ok", words: `OK · last delivered ${since(e.lastDeliveredAt, now)}${tail}` };
  return { tone: "idle", words: `Nothing sent yet${tail}` };
}

const STATUS: Record<WebhookDelivery["status"], string> = { pending: "waiting", delivered: "delivered", failed: "failed", dropped: "dropped" };

/** One delivery row: when, which event, its state, its tries and the last answer. */
export function deliveryWords(d: WebhookDelivery, now: number = Date.now()): { when: string; event: string; status: string; detail: string } {
  const answer = d.code != null ? `answered ${d.code}` : d.error ?? "";
  const again = d.status === "pending" && d.nextAt ? `next try in ${span(Math.max(0, Date.parse(d.nextAt) - now))}` : "";
  return {
    when: since(d.at, now),
    event: d.event,
    status: STATUS[d.status] ?? d.status,
    detail: [`${d.tries} ${d.tries === 1 ? "try" : "tries"}`, d.status === "delivered" ? "" : answer, again, d.status === "dropped" && d.error ? d.error : ""]
      .filter((x, i, all) => x && all.indexOf(x) === i).join(" · "),
  };
}
