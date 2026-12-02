// A person's own push address: an ntfy topic URL (https://<server>/<topic>, ntfy.sh or their own
// server), for a phone without Google's push. Its own field and its own sender path — never an
// entry in the browsers' push-service list (pushTarget.ts PUSH_HOSTS): any public host is allowed
// here, so the shape is narrow and every guard runs at every send:
//   • https on port 443, a DNS name (no address literal, no localhost), exactly one topic segment
//     of ntfy's own characters, no query, fragment or user name;
//   • the name resolved and EVERY answer judged by the shared rule with publicOnly, the request sent
//     to the judged address with the name for TLS (pushTarget.ts judgeHost + sendPinned);
//   • one POST, never a redirect followed, one wall-clock deadline, a capped answer;
//   • the message is ntfy's JSON publish (POST / with the topic in the body: title, text, tap target
//     and icon in UTF-8), the access token, if any, as a bearer. Spec: docs.ntfy.sh/publish
//     ("Publish as JSON", "Access tokens"; a message is at most 4,096 bytes).
// Unlike a browser push this is NOT end-to-end encrypted: the ntfy server can read it, and a public
// topic can be read by anyone who knows its name — the card says so. SERVER ONLY.

import type { request } from "node:https";
import { ADDRESS_RULE } from "../addressRule.generated.mjs";
import { judgeHost, sendPinned, TIMEOUT_MS, type Lookup, type PushAnswer } from "./pushTarget.ts";
import type { Payload } from "./pushSender.ts";

/** ntfy's own limit for one message (docs.ntfy.sh/publish, "Limitations").
 *  @test-only the test fills a message to it; ntfyMessage is its caller. */
export const NTFY_MAX_BYTES = 4096;
const TOPIC = /^\/([-_A-Za-z0-9]{1,64})$/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

export type NtfyAddress = { ok: true; url: string; host: string; topic: string } | { ok: false; error: string };

/** The address as the person typed it → the one form stored and sent to, or why not. */
export function ntfyAddress(raw: unknown): NtfyAddress {
  if (typeof raw !== "string") return { ok: false, error: "paste the address your ntfy app shows for the topic" };
  const s = raw.trim();
  if (s.length < 5 || s.length > 300) return { ok: false, error: "that address is missing or too long" };
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`); } catch { return { ok: false, error: "that is not a web address" }; }
  if (url.protocol !== "https:") return { ok: false, error: "the address must start with https://" };
  if (url.username || url.password || url.search || url.hash || s.includes("?") || s.includes("#")) {
    return { ok: false, error: "the address must be just the server and the topic, like https://ntfy.sh/your-topic" };
  }
  if (url.port) return { ok: false, error: "the address must be on the usual https port" };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (ADDRESS_RULE.ipFamily(host.replace(/^\[|\]$/g, "")) || host.startsWith("[")) return { ok: false, error: "use the server's name, not its number" };
  const labels = host.split(".");
  if (labels.length < 2 || host.length > 253 || !labels.every((l) => LABEL.test(l)) || ADDRESS_RULE.nameProblem(host, { publicOnly: true })) {
    return { ok: false, error: "that server name is not one the site can send to" };
  }
  const topic = TOPIC.exec(url.pathname.replace(/(.)\/$/, "$1"))?.[1];
  if (!topic) return { ok: false, error: "the address must end in one topic name (letters, numbers, - and _)" };
  return { ok: true, url: `https://${host}/${topic}`, host, topic };
}

/** An optional access token for a protected topic (ntfy's `tk_…` form). Never echoed back. */
export function ntfyToken(raw: unknown): { ok: true; token: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return { ok: true, token: null };
  if (typeof raw !== "string" || !/^tk_[A-Za-z0-9]{20,64}$/.test(raw.trim())) return { ok: false, error: "that is not an ntfy access token (they start with tk_)" };
  return { ok: true, token: raw.trim() };
}

/** The only failure words ever stored for an address or shown about one. A name the rule refused
 *  once resolved and a name that did not resolve read the SAME: anyone may type any name here, and
 *  two sentences would tell them which of the site's internal names exist (a DNS oracle). */
export function addressReason(a: PushAnswer): string {
  if (a.status !== 0) return a.status === 429 || a.status >= 500 ? `the address was busy (status ${a.status})` : `the address refused it (status ${a.status})`;
  return "error" in a && /did not answer in time/.test(a.error) ? "the address did not answer in time" : "the address could not be reached";
}

export type AddressSend = { url: string; token: string | null; payload: Payload; origin: string; urgent: boolean };
export type AddressTransport = (s: AddressSend) => Promise<PushAnswer>;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const sitePath = (p: unknown) => (typeof p === "string" && p.startsWith("/") && !p.startsWith("//") && !p.includes("\\") ? p : null);

/** The JSON ntfy is sent: the same words a browser notification shows, the tap target and the icon
 *  as absolute addresses on the site.
 *  @test-only exported so the test reads the JSON and its size; createNtfyTransport is its caller. */
export function ntfyMessage(s: AddressSend): Buffer {
  const a = ntfyAddress(s.url);
  const origin = s.origin.replace(/\/+$/, "");
  const icon = sitePath(s.payload.icon);
  const body = {
    topic: a.ok ? a.topic : "",
    title: clip(s.payload.title, 120),
    message: clip(s.payload.body, 1000),
    click: `${origin}${sitePath(s.payload.url) ?? "/"}`,
    ...(icon && origin.startsWith("https://") ? { icon: `${origin}${icon}` } : {}),
    priority: s.urgent ? 4 : 3,
  };
  return Buffer.from(JSON.stringify(body));
}

/** The connection a test makes to its local fake ntfy INSTEAD of the judged address, after the
 *  name was judged for real. Only a test passes it; the product's wiring passes no options. */
type TestConnection = { host: string; port: number; send: typeof request };

/** The real send: the address re-checked, judged, then one POST. Never throws, never follows a redirect. */
export function createNtfyTransport(o: { lookup?: Lookup; deadlineMs?: number; testServer?: TestConnection } = {}): AddressTransport {
  return async (s) => {
    const a = ntfyAddress(s.url);
    if (!a.ok) return { status: 0, error: a.error, final: true };
    const where = await judgeHost(a.host, o.lookup);
    // A refused address never becomes allowed by trying again; a name that did not resolve may.
    if (!where.ok) return { status: 0, error: where.error, final: !/does not resolve$/.test(where.error) };
    const body = ntfyMessage(s);
    const headers: Record<string, string> = {
      Host: a.host, "Content-Type": "application/json", "Content-Length": String(body.length),
      ...(s.token ? { Authorization: `Bearer ${s.token}` } : {}),
    };
    const t = o.testServer;
    return sendPinned({
      host: t ? t.host : where.address, family: t ? 4 : where.family, port: t ? t.port : 443, path: "/",
      servername: t ? undefined : a.host, headers, body, deadlineMs: o.deadlineMs ?? TIMEOUT_MS,
    }, t?.send);
  };
}
