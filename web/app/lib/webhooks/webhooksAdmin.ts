// Admin Panel → Utility → Webhooks, server side: stream-api's /webhooks routes (stream-api/webhook-out.js)
// read and driven for an admin. SERVER ONLY. stream-api owns the list, the queue and the secrets; this
// file only forwards, and turns "the module is off" (its routes are not mounted: 404) into a state.

import { streamApiFetch } from "../streamApi.ts";

/** One event an endpoint can take — the list stream-api sends (webhook-out.js EVENTS), never a copy. */
export type WebhookEvent = { id: string; label: string; description: string };
export type WebhookEndpoint = {
  id: string; name: string; url: string; enabled: boolean; events: string[];
  failingSince: string | null; lastDeliveredAt: string | null; pending: number; dropped: number;
};
export type WebhookDelivery = {
  id: string; event: string; status: "pending" | "delivered" | "failed" | "dropped"; tries: number;
  code: number | null; error: string | null; at: string; doneAt: string | null; nextAt: string | null;
};
export type WebhooksView = {
  /** The module runs (its routes answer). */
  on: boolean;
  /** Why the list could not be read (unreachable, a bad answer) — null when it was, or when the module is off. */
  error: string | null;
  events: WebhookEvent[];
  endpoints: WebhookEndpoint[];
};

const OFF: Omit<WebhooksView, "error"> = { on: false, events: [], endpoints: [] };

export async function webhooksStatus(): Promise<WebhooksView> {
  let res: Response;
  try { res = await streamApiFetch("/webhooks", { cache: "no-store" }); } catch { return { ...OFF, error: "the chat service did not answer" }; }
  if (res.status === 404) return { ...OFF, error: null };
  if (!res.ok) return { ...OFF, error: `the chat service answered ${res.status}` };
  const body = (await res.json().catch(() => null)) as { events?: unknown; endpoints?: unknown } | null;
  if (!body || !Array.isArray(body.events) || !Array.isArray(body.endpoints)) return { ...OFF, error: "the chat service answered nonsense" };
  return { on: true, error: null, events: body.events as WebhookEvent[], endpoints: body.endpoints as WebhookEndpoint[] };
}

async function forward(path: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  try {
    const res = await streamApiFetch(path, init);
    // The module's routes are not mounted while it is off.
    if (res.status === 404 && path === "/webhooks") return { status: 409, body: { error: "the Webhooks module is off" } };
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { status: 502, body: { error: "the chat service did not answer" } };
  }
}
const json = (b: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const ID = /^\d{1,18}$/;

/** Add an endpoint: { name, url, events }. The answer carries its signing secret, ONCE. */
export function createWebhook(body: Record<string, unknown>, adminId: string): Promise<{ status: number; body: unknown }> {
  return forward("/webhooks", json({ name: body.name, url: body.url, events: body.events, updatedBy: adminId }));
}

/** One endpoint's action: update (name, url, enabled, events) · rotate · test · remove. */
export function webhookAction(id: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  if (!ID.test(id)) return Promise.resolve({ status: 404, body: { error: "no such endpoint" } });
  const action = body.action;
  if (action === "rotate" || action === "test" || action === "remove") return forward(`/webhooks/${id}`, json({ action }));
  if (action !== "update") return Promise.resolve({ status: 400, body: { error: "unknown action" } });
  const patch: Record<string, unknown> = { action };
  for (const k of ["name", "url", "enabled", "events"] as const) if (k in body) patch[k] = body[k];
  return forward(`/webhooks/${id}`, json(patch));
}

/** One endpoint's newest deliveries (stream-api keeps 50). */
export async function webhookLog(id: string): Promise<{ status: number; body: unknown }> {
  if (!ID.test(id)) return { status: 404, body: { error: "no such endpoint" } };
  return forward(`/webhooks/${id}/log`, { cache: "no-store" });
}

/** The Doctor's facts: per endpoint its name, switch and how long it has failed — never its address. */
export async function webhookDoctorFacts(now: number = Date.now()): Promise<{ on: boolean; endpoints: { name: string; enabled: boolean; failingMinutes: number | null }[] } | null> {
  const v = await webhooksStatus();
  if (v.error) return null;
  return {
    on: v.on,
    endpoints: v.endpoints.map((e) => ({
      name: String(e.name),
      enabled: e.enabled === true,
      failingMinutes: e.failingSince && !Number.isNaN(Date.parse(e.failingSince)) ? Math.max(0, Math.floor((now - Date.parse(e.failingSince)) / 60_000)) : null,
    })),
  };
}
